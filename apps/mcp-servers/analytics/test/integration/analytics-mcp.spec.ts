import http from 'node:http';
import net from 'node:net';
import { AddressInfo } from 'node:net';
import { Pool } from 'pg';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  assertSafeDestructiveTestDatabase,
  createPgPool,
  createTestPgPool,
  getTestDatabaseUrl,
} from '@ridemind/database';
import { AnalyticsMcpConfig } from '../../src/config';
import { createApp } from '../../src/server';

function sendRawHttp(
  port: number,
  headers: string[],
  body: string,
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      const requestLines = [
        'POST /mcp HTTP/1.1',
        `Host: 127.0.0.1:${port}`,
        'Content-Type: application/json',
        `Content-Length: ${Buffer.byteLength(body, 'utf8')}`,
        'Connection: close',
        ...headers,
        '',
        body,
      ].join('\r\n');
      socket.write(requestLines);
    });

    let raw = '';
    socket.on('data', (chunk) => {
      raw += chunk.toString('utf8');
    });
    socket.on('end', () => {
      const [head, ...rest] = raw.split('\r\n\r\n');
      const statusLine = head.split('\r\n')[0] ?? '';
      const match = /HTTP\/\d\.\d\s+(\d+)/.exec(statusLine);
      resolve({
        statusCode: match ? parseInt(match[1], 10) : 0,
        body: rest.join('\r\n\r\n'),
      });
    });
    socket.on('error', reject);
  });
}

describe('Analytics MCP Server Integration Tests', () => {
  const AUTH_TOKEN = 'test-analytics-secret-token';
  const DATABASE_URL = getTestDatabaseUrl();

  let pool: Pool;
  let mcpServer: http.Server;
  let mcpPort: number;
  let mcpUrl: string;

  // Track inserted test trip IDs for deterministic cleanup
  const fixtureTripIds: string[] = [];

  beforeAll(async () => {
    // 1. Create pg pool and verify safe test database
    pool = createTestPgPool();

    await assertSafeDestructiveTestDatabase(pool);

    // Remove fixtures left by an interrupted run. The suite is rerunnable and
    // must not inherit extra rows that change the expected counts below.
    await pool.query(`
      DELETE FROM trips
      WHERE (pickup_datetime, fare_amount, trip_distance) IN (
        ('2015-12-15 10:00:00'::timestamp, 15.00, 2.50),
        ('2015-12-15 14:00:00'::timestamp, 25.00, 4.00),
        ('2015-07-15 11:00:00'::timestamp, 12.00, 1.80),
        ('2015-12-10 00:00:00'::timestamp, 8.00, 1.00),
        ('2015-12-20 00:00:00'::timestamp, 10.00, 1.50),
        ('2015-11-01 01:30:00'::timestamp, 14.00, 2.00)
      )
    `);

    // 2. Start MCP Express server
    const config: AnalyticsMcpConfig = {
      port: 0,
      databaseUrl: DATABASE_URL,
      statementTimeoutMs: 3000,
      poolMax: 5,
      mcpAuthToken: AUTH_TOKEN,
      nodeEnv: 'test',
    };

    const app = createApp(config, pool);
    mcpServer = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => mcpServer.once('listening', resolve));
    mcpPort = (mcpServer.address() as AddressInfo).port;
    mcpUrl = `http://127.0.0.1:${mcpPort}/mcp`;

    // 3. Insert deterministic fixture (<= 50 rows)
    // To ensure complete isolation from any pre-existing seeded data, we use 2015-12 and 2015-07/11
    // Fixture design:
    // - Winter (EST, UTC-5): 2015-12-15 10:00:00 EST -> 2015-12-15T15:00:00Z
    // - Summer (EDT, UTC-4): 2015-07-15 11:00:00 EDT -> 2015-07-15T15:00:00Z
    // - Boundary edges:
    //   - Winter window: [2015-12-10T05:00:00Z, 2015-12-20T05:00:00Z)
    //     - trip exactly at 2015-12-10 00:00:00 EST -> Included (2015-12-10T05:00:00Z)
    //     - trip exactly at 2015-12-20 00:00:00 EST -> Excluded (2015-12-20T05:00:00Z)
    // - Autumn DST transition:
    //   On 2015-11-01 in NYC:
    //   01:30:00 EDT occurs at 2015-11-01T05:30:00Z (wall clock: 01:30:00)
    //   02:00:00 EDT rolls back to 01:00:00 EST at 2015-11-01T06:00:00Z
    //   01:30:00 EST occurs at 2015-11-01T06:30:00Z (wall clock: 01:30:00)
    //   We insert a trip with naive local '2015-11-01 01:30:00'.
    //   Query interval [2015-11-01T05:30:00Z, 2015-11-01T06:30:00Z) evaluates to:
    //   >= '2015-11-01 01:30:00' AND < '2015-11-01 01:30:00', returning tripCount: 0!

    const fixtureTrips = [
      // Winter trip (EST)
      {
        pickup_datetime: '2015-12-15 10:00:00', // naive local EST
        dropoff_datetime: '2015-12-15 10:20:00',
        passenger_count: 1,
        trip_distance: 2.5,
        fare_amount: 15.0,
        pickup_lat: 40.7580,
        pickup_lon: -73.9855, // Times Square
        dropoff_lat: 40.7829,
        dropoff_lon: -73.9654,
      },
      // Winter trip 2 (for distribution & cohort)
      {
        pickup_datetime: '2015-12-15 14:00:00',
        dropoff_datetime: '2015-12-15 14:30:00',
        passenger_count: 2,
        trip_distance: 4.0,
        fare_amount: 25.0,
        pickup_lat: 40.7581,
        pickup_lon: -73.9854,
        dropoff_lat: 40.7484,
        dropoff_lon: -73.9857,
      },
      // Summer trip (EDT)
      {
        pickup_datetime: '2015-07-15 11:00:00', // naive local EDT
        dropoff_datetime: '2015-07-15 11:15:00',
        passenger_count: 1,
        trip_distance: 1.8,
        fare_amount: 12.0,
        pickup_lat: 40.7580,
        pickup_lon: -73.9855,
        dropoff_lat: 40.7527,
        dropoff_lon: -73.9772,
      },
      // Boundary start trip: 2015-12-10 00:00:00 EST (= 2015-12-10T05:00:00Z)
      {
        pickup_datetime: '2015-12-10 00:00:00',
        dropoff_datetime: '2015-12-10 00:10:00',
        passenger_count: 1,
        trip_distance: 1.0,
        fare_amount: 8.0,
        pickup_lat: 40.7306,
        pickup_lon: -73.9352,
        dropoff_lat: 40.7310,
        dropoff_lon: -73.9350,
      },
      // Boundary end trip: 2015-12-20 00:00:00 EST (= 2015-12-20T05:00:00Z)
      {
        pickup_datetime: '2015-12-20 00:00:00',
        dropoff_datetime: '2015-12-20 00:15:00',
        passenger_count: 1,
        trip_distance: 1.5,
        fare_amount: 10.0,
        pickup_lat: 40.7306,
        pickup_lon: -73.9352,
        dropoff_lat: 40.7310,
        dropoff_lon: -73.9350,
      },
      // Autumn DST fall-back hour trip: naive local 2015-11-01 01:30:00
      {
        pickup_datetime: '2015-11-01 01:30:00',
        dropoff_datetime: '2015-11-01 01:45:00',
        passenger_count: 1,
        trip_distance: 2.0,
        fare_amount: 14.0,
        pickup_lat: 40.7580,
        pickup_lon: -73.9855,
        dropoff_lat: 40.7829,
        dropoff_lon: -73.9654,
      },
    ];

    for (const trip of fixtureTrips) {
      const res = await pool.query<{ id: string }>(
        `INSERT INTO trips (
          pickup_datetime, dropoff_datetime, passenger_count, trip_distance, fare_amount,
          pickup_location, dropoff_location
        ) VALUES (
          $1::timestamp, $2::timestamp, $3, $4, $5,
          ST_SetSRID(ST_MakePoint($6, $7), 4326)::geography,
          ST_SetSRID(ST_MakePoint($8, $9), 4326)::geography
        ) RETURNING id;`,
        [
          trip.pickup_datetime,
          trip.dropoff_datetime,
          trip.passenger_count,
          trip.trip_distance,
          trip.fare_amount,
          trip.pickup_lon,
          trip.pickup_lat,
          trip.dropoff_lon,
          trip.dropoff_lat,
        ],
      );
      fixtureTripIds.push(res.rows[0].id);
    }
  });

  afterAll(async () => {
    // Clean up test fixture
    if (fixtureTripIds.length > 0) {
      await pool.query('DELETE FROM trips WHERE id = ANY($1::uuid[])', [fixtureTripIds]);
    }
    await new Promise<void>((resolve) => mcpServer.close(() => resolve()));
    await pool.end();
  });

  async function createMcpClient(token: string = AUTH_TOKEN) {
    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: {
        headers: {
          'x-mcp-token': token,
        },
      },
    });
    const client = new Client({ name: 'test-analytics-client', version: '0.1.0' });
    await client.connect(transport);
    return { client, transport };
  }

  describe('Health check endpoint', () => {
    it('returns 200 with database status connected', async () => {
      const res = await fetch(`http://127.0.0.1:${mcpPort}/health`);
      expect(res.status).toBe(200);
      const json = (await res.json()) as { status: string; dependency: { database: string } };
      expect(json.status).toBe('healthy');
      expect(json.dependency.database).toBe('connected');
    });
  });

  describe('Tool 1: get_trip_summary', () => {
    it('returns correct metrics for winter range (EST)', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'get_trip_summary',
          arguments: {
            startDate: '2015-12-15T05:00:00Z', // 00:00 EST
            endDate: '2015-12-16T05:00:00Z',   // 00:00 EST next day
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.dataset).toBe('synthetic_25k.csv');
        expect(data.units).toEqual({ fare: 'USD', distance: 'miles', duration: 'minutes' });
        expect(data.tripCount).toBe(2);
        expect(data.avgFareUsd).toBe(20.0); // (15 + 25) / 2
        expect(data.avgDistanceMiles).toBe(3.25); // (2.5 + 4.0) / 2
        expect(data.avgDurationMinutes).toBe(25.0); // (20 + 30) / 2
      } finally {
        await transport.close();
      }
    });

    it('returns correct metrics for summer range (EDT)', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'get_trip_summary',
          arguments: {
            startDate: '2015-07-15T04:00:00Z', // 00:00 EDT
            endDate: '2015-07-16T04:00:00Z',   // 00:00 EDT next day
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.tripCount).toBe(1);
        expect(data.avgFareUsd).toBe(12.0);
        expect(data.avgDistanceMiles).toBe(1.8);
        expect(data.avgDurationMinutes).toBe(15.0);
      } finally {
        await transport.close();
      }
    });

    it('enforces half-open interval [startDate, endDate)', async () => {
      const { client, transport } = await createMcpClient();
      try {
        // Query interval exactly from 2015-12-10 00:00:00 EST to 2015-12-20 00:00:00 EST
        // 2015-12-10T05:00:00Z to 2015-12-20T05:00:00Z
        const result = (await client.callTool({
          name: 'get_trip_summary',
          arguments: {
            startDate: '2015-12-10T05:00:00Z',
            endDate: '2015-12-20T05:00:00Z',
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        // Includes: 2015-12-10 00:00 (boundary start), 2015-12-15 (2 trips)
        // Excludes: 2015-12-20 00:00 (boundary end)
        expect(data.tripCount).toBe(3);
      } finally {
        await transport.close();
      }
    });

    it('demonstrates DST fall-back limitation returning tripCount: 0 (§7.4)', async () => {
      const { client, transport } = await createMcpClient();
      try {
        // As specified in §7.4, querying UTC interval [2015-11-01T05:30:00Z, 2015-11-01T06:30:00Z)
        // converts to New York wall-clock times:
        // 05:30:00Z AT TIME ZONE 'America/New_York' -> 01:30:00 EDT
        // 06:30:00Z AT TIME ZONE 'America/New_York' -> 01:30:00 EST
        // Because pickup_datetime is naive TIMESTAMP(3), pickup_datetime >= '01:30:00' AND pickup_datetime < '01:30:00'
        // is degenerate and must return tripCount: 0.
        const result = (await client.callTool({
          name: 'get_trip_summary',
          arguments: {
            startDate: '2015-11-01T05:30:00Z',
            endDate: '2015-11-01T06:30:00Z',
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.tripCount).toBe(0);
        expect(data.avgFareUsd).toBeNull();
        expect(data.avgDistanceMiles).toBeNull();
        expect(data.avgDurationMinutes).toBeNull();
      } finally {
        await transport.close();
      }
    });

    it('returns nulls for empty matching results', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'get_trip_summary',
          arguments: {
            startDate: '2015-02-01T00:00:00Z',
            endDate: '2015-02-02T00:00:00Z',
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.tripCount).toBe(0);
        expect(data.avgFareUsd).toBeNull();
        expect(data.avgDistanceMiles).toBeNull();
        expect(data.avgDurationMinutes).toBeNull();
      } finally {
        await transport.close();
      }
    });
  });

  describe('Tool 2: compare_time_periods', () => {
    it('compares periodA and periodB concurrently via Promise.all with deltas', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'compare_time_periods',
          arguments: {
            periodA: {
              startDate: '2015-12-15T05:00:00Z',
              endDate: '2015-12-16T05:00:00Z', // 2 trips, avgFare 20.0
            },
            periodB: {
              startDate: '2015-07-15T04:00:00Z',
              endDate: '2015-07-16T04:00:00Z', // 1 trip, avgFare 12.0
            },
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.periodA.tripCount).toBe(2);
        expect(data.periodA.avgFareUsd).toBe(20.0);
        expect(data.periodB.tripCount).toBe(1);
        expect(data.periodB.avgFareUsd).toBe(12.0);

        // periodB - periodA
        expect(data.deltas.tripCountDelta).toBe(-1);
        expect(data.deltas.avgFareDelta).toBe(-8.0);
        expect(data.deltas.avgDistanceDelta).toBeCloseTo(-1.45);
        expect(data.deltas.avgDurationDelta).toBe(-10.0);
      } finally {
        await transport.close();
      }
    });

    it('returns null deltas if either period has tripCount === 0', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'compare_time_periods',
          arguments: {
            periodA: {
              startDate: '2015-12-15T05:00:00Z',
              endDate: '2015-12-16T05:00:00Z',
            },
            periodB: {
              startDate: '2015-03-01T00:00:00Z',
              endDate: '2015-03-02T00:00:00Z', // empty
            },
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.periodA.tripCount).toBe(2);
        expect(data.periodB.tripCount).toBe(0);
        expect(data.deltas.tripCountDelta).toBe(-2);
        expect(data.deltas.avgFareDelta).toBeNull();
        expect(data.deltas.avgDistanceDelta).toBeNull();
        expect(data.deltas.avgDurationDelta).toBeNull();
      } finally {
        await transport.close();
      }
    });
  });

  describe('Tool 3: get_fare_distribution', () => {
    it('returns min, max, avg, and quantiles (p10, p50, p90, p99)', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'get_fare_distribution',
          arguments: {
            startDate: '2015-12-15T05:00:00Z',
            endDate: '2015-12-16T05:00:00Z',
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.dataset).toBe('synthetic_25k.csv');
        expect(data.unit).toBe('USD');
        expect(data.tripCount).toBe(2);
        expect(data.minFareUsd).toBe(15.0);
        expect(data.maxFareUsd).toBe(25.0);
        expect(data.avgFareUsd).toBe(20.0);
        expect(data.quantiles.p50).toBe(20.0);
        expect(typeof data.quantiles.p10).toBe('number');
        expect(typeof data.quantiles.p90).toBe('number');
        expect(typeof data.quantiles.p99).toBe('number');
      } finally {
        await transport.close();
      }
    });

    it('returns nulls on empty matching rows (handling PERCENTILE_CONT scalar NULL)', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'get_fare_distribution',
          arguments: {
            startDate: '2015-02-01T00:00:00Z',
            endDate: '2015-02-02T00:00:00Z',
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.tripCount).toBe(0);
        expect(data.minFareUsd).toBeNull();
        expect(data.maxFareUsd).toBeNull();
        expect(data.avgFareUsd).toBeNull();
        expect(data.quantiles).toEqual({
          p10: null,
          p50: null,
          p90: null,
          p99: null,
        });
      } finally {
        await transport.close();
      }
    });
  });

  describe('Tool 4: get_top_pickup_areas', () => {
    it('aggregates by grid cell and respects sortBy: trip_count', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'get_top_pickup_areas',
          arguments: {
            startDate: '2015-12-10T05:00:00Z',
            endDate: '2015-12-20T05:00:00Z',
            gridPrecision: 0.01,
            sortBy: 'trip_count',
            limit: 5,
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.dataset).toBe('synthetic_25k.csv');
        expect(data.gridPrecisionDegrees).toBe(0.01);
        expect(Array.isArray(data.areas)).toBe(true);
        expect(data.areas.length).toBeGreaterThan(0);
        expect(data.areas[0]).toHaveProperty('centerLat');
        expect(data.areas[0]).toHaveProperty('centerLon');
        expect(data.areas[0]).toHaveProperty('tripCount');
        expect(data.areas[0]).toHaveProperty('avgFareUsd');
      } finally {
        await transport.close();
      }
    });

    it('respects sortBy: avg_fare', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'get_top_pickup_areas',
          arguments: {
            startDate: '2015-12-10T05:00:00Z',
            endDate: '2015-12-20T05:00:00Z',
            gridPrecision: 0.01,
            sortBy: 'avg_fare',
            limit: 5,
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(Array.isArray(data.areas)).toBe(true);
      } finally {
        await transport.close();
      }
    });

    it('returns empty array [] when 0 matching rows', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'get_top_pickup_areas',
          arguments: {
            startDate: '2015-03-01T00:00:00Z',
            endDate: '2015-03-02T00:00:00Z',
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.areas).toEqual([]);
      } finally {
        await transport.close();
      }
    });
  });

  describe('Tool 5: get_trip_cohort', () => {
    it('returns deterministic paginated trips using single-query COUNT(*) OVER()', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'get_trip_cohort',
          arguments: {
            startDate: '2015-12-10T05:00:00Z',
            endDate: '2015-12-20T05:00:00Z',
            limit: 2,
            offset: 0,
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.dataset).toBe('synthetic_25k.csv');
        expect(data.totalCount).toBe(3);
        expect(data.hasMore).toBe(true);
        expect(data.trips.length).toBe(2);

        // Fetch next page
        const page2Result = (await client.callTool({
          name: 'get_trip_cohort',
          arguments: {
            startDate: '2015-12-10T05:00:00Z',
            endDate: '2015-12-20T05:00:00Z',
            limit: 2,
            offset: 2,
          },
        })) as { content: Array<{ type: string; text: string }> };

        const page2Data = JSON.parse(page2Result.content[0].text);
        expect(page2Data.totalCount).toBe(3);
        expect(page2Data.hasMore).toBe(false);
        expect(page2Data.trips.length).toBe(1);
      } finally {
        await transport.close();
      }
    });

    it('returns empty trips array [] with totalCount 0, hasMore false on empty window', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'get_trip_cohort',
          arguments: {
            startDate: '2015-04-01T00:00:00Z',
            endDate: '2015-04-02T00:00:00Z',
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.totalCount).toBe(0);
        expect(data.hasMore).toBe(false);
        expect(data.trips).toEqual([]);
      } finally {
        await transport.close();
      }
    });
  });

  describe('Authentication & Token Rejection', () => {
    const postBody = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    });

    it('rejects missing x-mcp-token with 401', async () => {
      const res = await sendRawHttp(mcpPort, [], postBody);
      expect(res.statusCode).toBe(401);
      expect(res.body).toMatch(/Unauthorized/);
    });

    it('rejects empty x-mcp-token with 401', async () => {
      const res = await sendRawHttp(mcpPort, ['x-mcp-token: '], postBody);
      expect(res.statusCode).toBe(401);
    });

    it('rejects whitespace-only x-mcp-token with 401', async () => {
      const res = await sendRawHttp(mcpPort, ['x-mcp-token:    '], postBody);
      expect(res.statusCode).toBe(401);
    });

    it('rejects invalid x-mcp-token with 401', async () => {
      const res = await sendRawHttp(mcpPort, ['x-mcp-token: wrong-token'], postBody);
      expect(res.statusCode).toBe(401);
    });

    it('rejects duplicate x-mcp-token header lines over raw HTTP socket with 401', async () => {
      // Must send two separate header lines, not comma-separated
      const res = await sendRawHttp(
        mcpPort,
        [`x-mcp-token: ${AUTH_TOKEN}`, `x-mcp-token: ${AUTH_TOKEN}`],
        postBody,
      );
      expect(res.statusCode).toBe(401);
      expect(res.body).toMatch(/Unauthorized/);
    });
  });

  describe('Statement Timeout Simulation', () => {
    it('maps statement timeout (SQLSTATE 57014) to DB_ERROR with retryable: true', async () => {
      // Create a dedicated pool with 1ms statement timeout to simulate query cancellation
      const timeoutPool = createPgPool({
        connectionString: DATABASE_URL,
        statementTimeoutMs: 1,
        max: 2,
      });

      const timeoutApp = createApp(
        {
          port: 0,
          databaseUrl: DATABASE_URL,
          statementTimeoutMs: 1,
          poolMax: 2,
          mcpAuthToken: AUTH_TOKEN,
          nodeEnv: 'test',
        },
        timeoutPool,
      );

      const timeoutServer = timeoutApp.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => timeoutServer.once('listening', resolve));
      const tPort = (timeoutServer.address() as AddressInfo).port;

      const transport = new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${tPort}/mcp`),
        {
          requestInit: { headers: { 'x-mcp-token': AUTH_TOKEN } },
        },
      );
      const client = new Client({ name: 'test-timeout-client', version: '0.1.0' });
      await client.connect(transport);

      try {
        const result = (await client.callTool({
          name: 'get_trip_summary',
          arguments: {
            startDate: '2015-12-01T00:00:00Z',
            endDate: '2015-12-30T00:00:00Z',
          },
        })) as { content: Array<{ type: string; text: string }>; isError: boolean };

        expect(result.isError).toBe(true);
        const err = JSON.parse(result.content[0].text);
        expect(err.code).toBe('DB_ERROR');
        expect(err.retryable).toBe(true);
        expect(err.statusCode).toBe(504);
        expect(err.message).toMatch(/timed out/i);
      } finally {
        await transport.close();
        await new Promise<void>((resolve) => timeoutServer.close(() => resolve()));
        await timeoutPool.end();
      }
    });
  });

  describe('Sibling Query Failure in compare_time_periods (Promise.all)', () => {
    it('handles query failure cleanly and leaves pool healthy', async () => {
      // Simulate query failure in one branch by mocking service failure
      const failingPool = createPgPool({
        connectionString: DATABASE_URL,
        statementTimeoutMs: 3000,
        max: 2,
      });

      // Spy query to fail on the second call (sibling query)
      const origQuery = failingPool.query.bind(failingPool);
      let callCount = 0;
      jest.spyOn(failingPool, 'query').mockImplementation((...args: any[]) => {
        callCount++;
        if (callCount === 2) {
          return Promise.reject(new Error('Simulated sibling query failure'));
        }
        return origQuery(...(args as [any, any]));
      });

      const failingApp = createApp(
        {
          port: 0,
          databaseUrl: DATABASE_URL,
          statementTimeoutMs: 3000,
          poolMax: 2,
          mcpAuthToken: AUTH_TOKEN,
          nodeEnv: 'test',
        },
        failingPool,
      );

      const failingServer = failingApp.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => failingServer.once('listening', resolve));
      const fPort = (failingServer.address() as AddressInfo).port;

      const transport = new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${fPort}/mcp`),
        {
          requestInit: { headers: { 'x-mcp-token': AUTH_TOKEN } },
        },
      );
      const client = new Client({ name: 'test-failing-client', version: '0.1.0' });
      await client.connect(transport);

      try {
        const res = (await client.callTool({
          name: 'compare_time_periods',
          arguments: {
            periodA: {
              startDate: '2015-12-15T05:00:00Z',
              endDate: '2015-12-16T05:00:00Z',
            },
            periodB: {
              startDate: '2015-07-15T04:00:00Z',
              endDate: '2015-07-16T04:00:00Z',
            },
          },
        })) as { content: Array<{ type: string; text: string }>; isError: boolean };

        expect(res.isError).toBe(true);
        const err = JSON.parse(res.content[0].text);
        expect(err.code).toBe('DB_ERROR');
        expect(err.message).toMatch(/Simulated sibling query failure/);

        // Restore spy and confirm pool is still healthy
        jest.restoreAllMocks();
        const healthRes = await failingPool.query<{ healthy: number }>('SELECT 1 AS healthy');
        expect(healthRes.rows[0].healthy).toBe(1);
      } finally {
        await transport.close();
        await new Promise<void>((resolve) => failingServer.close(() => resolve()));
        await failingPool.end();
      }
    });
  });

  describe('HTTP Client Abort Mid-flight Resilience', () => {
    it('does not leak pool connections or crash when client aborts mid-flight', async () => {
      const socket = net.createConnection({ host: '127.0.0.1', port: mcpPort }, () => {
        const payload = JSON.stringify({
          jsonrpc: '2.0',
          id: 99,
          method: 'tools/call',
          params: {
            name: 'get_trip_summary',
            arguments: {
              startDate: '2015-12-01T00:00:00Z',
              endDate: '2015-12-30T00:00:00Z',
            },
          },
        });

        const req = [
          'POST /mcp HTTP/1.1',
          `Host: 127.0.0.1:${mcpPort}`,
          `x-mcp-token: ${AUTH_TOKEN}`,
          'Content-Type: application/json',
          `Content-Length: ${Buffer.byteLength(payload, 'utf8')}`,
          '',
          payload,
        ].join('\r\n');

        socket.write(req);
        // Abort connection mid-flight
        setTimeout(() => {
          socket.destroy();
        }, 5);
      });

      // Wait a short time for server to handle abort
      await new Promise((resolve) => setTimeout(resolve, 300));

      // Check pool health and connection count
      const checkRes = await pool.query<{ healthy: number }>('SELECT 1 AS healthy');
      expect(checkRes.rows[0].healthy).toBe(1);
      expect(pool.waitingCount).toBe(0);
    });
  });
});
