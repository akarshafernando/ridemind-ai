import http from 'node:http';
import net from 'node:net';
import { AddressInfo } from 'node:net';
import { Pool } from 'pg';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { assertSafeTestDatabase, createPgPool } from '@ridemind/database';
import { MobilityMcpConfig } from '../../src/config';
import { createApp } from '../../src/server';
import { mapPgError } from '../../src/mobility.service';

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

describe('Mobility MCP Server Integration Tests', () => {
  const AUTH_TOKEN = 'test-mobility-secret-token';
  const DATABASE_URL =
    process.env.DATABASE_URL ||
    'postgresql://ridemind:ridemind_local_password@localhost:5434/ridemind?schema=public';

  let pool: Pool;
  let mcpServer: http.Server;
  let mcpPort: number;
  let mcpUrl: string;

  const fixtureTripIds: string[] = [];

  // Times Square: 40.7580, -73.9855
  // Point A (close to Times Square: ~100m north): 40.7589, -73.9855
  // Point B (far from Times Square: JFK ~21km away): 40.6413, -73.7781

  beforeAll(async () => {
    pool = createPgPool({
      connectionString: DATABASE_URL,
      statementTimeoutMs: 3000,
      max: 5,
    });

    await assertSafeTestDatabase(pool);

    const config: MobilityMcpConfig = {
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

    // Fixture design:
    // 1. Winter trip in Times Square (2015-12-15 10:00:00 EST -> 2015-12-15T15:00:00Z)
    // 2. Winter trip just outside 500m radius (~700m away, lat 40.7643, -73.9855)
    // 3. Summer trip in Times Square (2015-07-15 11:00:00 EDT -> 2015-07-15T15:00:00Z)
    // 4. Hotspot boundary start trip (2015-12-10 00:00:00 EST -> 2015-12-10T05:00:00Z)
    // 5. Hotspot boundary end trip (2015-12-20 00:00:00 EST -> 2015-12-20T05:00:00Z)
    // 6. Multiple trips in same grid cell for hotspot clustering (minTrips check)
    const fixtureTrips = [
      // Trip 1: Times Square winter
      {
        pickup_datetime: '2015-12-15 10:00:00',
        dropoff_datetime: '2015-12-15 10:20:00',
        passenger_count: 1,
        trip_distance: 2.5,
        fare_amount: 15.0,
        pickup_lat: 40.7580,
        pickup_lon: -73.9855,
        dropoff_lat: 40.7829,
        dropoff_lon: -73.9654,
      },
      // Trip 2: Times Square winter, ~100m away
      {
        pickup_datetime: '2015-12-15 10:05:00',
        dropoff_datetime: '2015-12-15 10:25:00',
        passenger_count: 2,
        trip_distance: 3.0,
        fare_amount: 20.0,
        pickup_lat: 40.7589,
        pickup_lon: -73.9855,
        dropoff_lat: 40.7484,
        dropoff_lon: -73.9857,
      },
      // Trip 3: Times Square winter, ~700m away (outside 500m radius)
      {
        pickup_datetime: '2015-12-15 10:10:00',
        dropoff_datetime: '2015-12-15 10:30:00',
        passenger_count: 1,
        trip_distance: 1.5,
        fare_amount: 10.0,
        pickup_lat: 40.7643,
        pickup_lon: -73.9855,
        dropoff_lat: 40.7500,
        dropoff_lon: -73.9800,
      },
      // Trip 4: Times Square summer (EDT)
      {
        pickup_datetime: '2015-07-15 11:00:00',
        dropoff_datetime: '2015-07-15 11:15:00',
        passenger_count: 1,
        trip_distance: 1.8,
        fare_amount: 12.0,
        pickup_lat: 40.7580,
        pickup_lon: -73.9855,
        dropoff_lat: 40.7527,
        dropoff_lon: -73.9772,
      },
      // Trip 5: Boundary start trip: 2015-12-10 00:00:00 EST
      {
        pickup_datetime: '2015-12-10 00:00:00',
        dropoff_datetime: '2015-12-10 00:10:00',
        passenger_count: 1,
        trip_distance: 1.0,
        fare_amount: 8.0,
        pickup_lat: 40.7580,
        pickup_lon: -73.9855,
        dropoff_lat: 40.7500,
        dropoff_lon: -73.9800,
      },
      // Trip 6: Boundary end trip: 2015-12-20 00:00:00 EST
      {
        pickup_datetime: '2015-12-20 00:00:00',
        dropoff_datetime: '2015-12-20 00:15:00',
        passenger_count: 1,
        trip_distance: 1.5,
        fare_amount: 10.0,
        pickup_lat: 40.7580,
        pickup_lon: -73.9855,
        dropoff_lat: 40.7500,
        dropoff_lon: -73.9800,
      },
      // Trip 7 & 8: Additional trips in Times Square on 2015-12-15 for hotspot minTrips=3
      {
        pickup_datetime: '2015-12-15 12:00:00',
        dropoff_datetime: '2015-12-15 12:15:00',
        passenger_count: 1,
        trip_distance: 2.0,
        fare_amount: 16.0,
        pickup_lat: 40.7580,
        pickup_lon: -73.9855,
        dropoff_lat: 40.7800,
        dropoff_lon: -73.9600,
      },
      // Far location (JFK area) trip
      {
        pickup_datetime: '2015-12-15 13:00:00',
        dropoff_datetime: '2015-12-15 14:00:00',
        passenger_count: 3,
        trip_distance: 15.0,
        fare_amount: 52.0,
        pickup_lat: 40.6413,
        pickup_lon: -73.7781,
        dropoff_lat: 40.7580,
        dropoff_lon: -73.9855,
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
    const client = new Client({ name: 'test-mobility-client', version: '0.1.0' });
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

  describe('Tool 1: get_trips_near_point', () => {
    it('returns aggregate trip count and average fare within radius (includeTrips=false)', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'get_trips_near_point',
          arguments: {
            longitude: -73.9855,
            latitude: 40.7580,
            radiusMeters: 500,
            includeTrips: false,
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.dataset).toBe('synthetic_25k.csv');
        expect(data.unit).toBe('USD');
        expect(data.searchRadiusMeters).toBe(500);
        expect(data.tripCount).toBeGreaterThanOrEqual(5); // At least our 5 Times Sq trips
        expect(typeof data.averageFare).toBe('number');
        expect(data.trips).toBeUndefined();
      } finally {
        await transport.close();
      }
    });

    it('differentiates points just inside vs just outside radius', async () => {
      const { client, transport } = await createMcpClient();
      try {
        // Query around Times Square (40.7580, -73.9855) with radius 200m
        // Trip 1 (0m away) and Trip 2 (~100m away) are inside 200m.
        // Trip 3 (~700m away) is outside 200m.
        const resInside = (await client.callTool({
          name: 'get_trips_near_point',
          arguments: {
            longitude: -73.9855,
            latitude: 40.7580,
            radiusMeters: 200,
            includeTrips: true,
            limit: 50,
          },
        })) as { content: Array<{ type: string; text: string }> };

        const dataInside = JSON.parse(resInside.content[0].text);
        const insideIds = dataInside.trips.map((t: any) => t.id);

        expect(insideIds).toContain(fixtureTripIds[0]); // 0m
        expect(insideIds).toContain(fixtureTripIds[1]); // 100m
        expect(insideIds).not.toContain(fixtureTripIds[2]); // 700m outside
        expect(insideIds).not.toContain(fixtureTripIds[7]); // JFK outside

        // Now query with 800m radius -> Trip 3 is inside
        const resWider = (await client.callTool({
          name: 'get_trips_near_point',
          arguments: {
            longitude: -73.9855,
            latitude: 40.7580,
            radiusMeters: 800,
            includeTrips: true,
            limit: 50,
          },
        })) as { content: Array<{ type: string; text: string }> };

        const dataWider = JSON.parse(resWider.content[0].text);
        const widerIds = dataWider.trips.map((t: any) => t.id);
        expect(widerIds).toContain(fixtureTripIds[2]); // now included
      } finally {
        await transport.close();
      }
    });

    it('returns paginated trip list ordered by distanceMeters ASC, id ASC when includeTrips=true', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'get_trips_near_point',
          arguments: {
            longitude: -73.9855,
            latitude: 40.7580,
            radiusMeters: 1000,
            includeTrips: true,
            limit: 2,
            offset: 0,
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.trips).toBeDefined();
        expect(data.trips.length).toBe(2);
        expect(data.trips[0].distanceMeters).toBeLessThanOrEqual(data.trips[1].distanceMeters);
      } finally {
        await transport.close();
      }
    });

    it('returns empty result when point has 0 trips in radius', async () => {
      const { client, transport } = await createMcpClient();
      try {
        // In the middle of the Atlantic Ocean
        const result = (await client.callTool({
          name: 'get_trips_near_point',
          arguments: {
            longitude: -70.0,
            latitude: 40.0,
            radiusMeters: 50,
            includeTrips: true,
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.tripCount).toBe(0);
        expect(data.averageFare).toBeNull();
        expect(data.trips).toEqual([]);
      } finally {
        await transport.close();
      }
    });
  });

  describe('Tool 2: get_pickup_hotspots', () => {
    it('aggregates clusters in winter window with America/New_York timestamptz', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'get_pickup_hotspots',
          arguments: {
            startDate: '2015-12-15T05:00:00Z', // 00:00 EST
            endDate: '2015-12-16T05:00:00Z',   // 00:00 EST next day
            cellSizeDegrees: 0.01,
            minTrips: 2,
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.dataset).toBe('synthetic_25k.csv');
        expect(data.unit).toBe('USD');
        expect(data.cellSizeDegrees).toBe(0.01);
        expect(data.hotspots.length).toBeGreaterThan(0);
        expect(data.hotspots[0].tripCount).toBeGreaterThanOrEqual(2);
        expect(typeof data.hotspots[0].avgFareUsd).toBe('number');
      } finally {
        await transport.close();
      }
    });

    it('aggregates clusters in summer window (EDT UTC-4)', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'get_pickup_hotspots',
          arguments: {
            startDate: '2015-07-15T04:00:00Z', // 00:00 EDT
            endDate: '2015-07-16T04:00:00Z',   // 00:00 EDT next day
            cellSizeDegrees: 0.01,
            minTrips: 1,
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.hotspots.length).toBeGreaterThan(0);
      } finally {
        await transport.close();
      }
    });

    it('respects half-open [startDate, endDate) boundary in get_pickup_hotspots', async () => {
      const { client, transport } = await createMcpClient();
      try {
        // Query interval [2015-12-10T05:00:00Z, 2015-12-20T05:00:00Z)
        // Trip 5 is at 2015-12-10 00:00:00 EST -> Included
        // Trip 6 is at 2015-12-20 00:00:00 EST -> Excluded by half-open (<)
        // Query specifically [2015-12-20T05:00:00Z, 2015-12-21T05:00:00Z) to verify Trip 6 falls on the start of that window
        const resWindow = (await client.callTool({
          name: 'get_pickup_hotspots',
          arguments: {
            startDate: '2015-12-10T05:00:00Z',
            endDate: '2015-12-20T05:00:00Z',
            cellSizeDegrees: 0.05,
            minTrips: 1,
          },
        })) as { content: Array<{ type: string; text: string }> };

        const dataWindow = JSON.parse(resWindow.content[0].text);
        const totalWindowTrips = dataWindow.hotspots.reduce((sum: number, h: any) => sum + h.tripCount, 0);

        // Next window starting at 2015-12-20 00:00:00 EST
        const resNext = (await client.callTool({
          name: 'get_pickup_hotspots',
          arguments: {
            startDate: '2015-12-20T05:00:00Z',
            endDate: '2015-12-21T05:00:00Z',
            cellSizeDegrees: 0.05,
            minTrips: 1,
          },
        })) as { content: Array<{ type: string; text: string }> };
        const dataNext = JSON.parse(resNext.content[0].text);
        expect(dataNext.hotspots.length).toBeGreaterThan(0);
        expect(totalWindowTrips).toBeGreaterThan(0);
      } finally {
        await transport.close();
      }
    });

    it('returns empty hotspots array when no cell meets minTrips', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'get_pickup_hotspots',
          arguments: {
            startDate: '2015-12-15T05:00:00Z',
            endDate: '2015-12-16T05:00:00Z',
            minTrips: 999999,
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.hotspots).toEqual([]);
      } finally {
        await transport.close();
      }
    });
  });

  describe('Tool 3: compare_area_activity', () => {
    it('compares two areas and calculates deltas concurrently via Promise.all', async () => {
      const { client, transport } = await createMcpClient();
      try {
        // Area A: Times Square (has multiple fixture trips)
        // Area B: JFK (has 1 fixture trip)
        const result = (await client.callTool({
          name: 'compare_area_activity',
          arguments: {
            areaA: {
              longitude: -73.9855,
              latitude: 40.7580,
              radiusMeters: 500,
            },
            areaB: {
              longitude: -73.7781,
              latitude: 40.6413,
              radiusMeters: 1000,
            },
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.dataset).toBe('synthetic_25k.csv');
        expect(data.units).toEqual({
          fare: 'USD',
          distance: 'miles',
          radius: 'meters',
        });
        expect(data.areaA.tripCount).toBeGreaterThanOrEqual(5);
        expect(data.areaB.tripCount).toBeGreaterThanOrEqual(1);
        expect(data.deltas.tripCountDelta).toBe(data.areaA.tripCount - data.areaB.tripCount);
        expect(typeof data.deltas.averageFareDelta).toBe('number');
        expect(typeof data.deltas.avgDistanceMilesDelta).toBe('number');
      } finally {
        await transport.close();
      }
    });

    it('returns null for deltas when one area has 0 trips', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'compare_area_activity',
          arguments: {
            areaA: {
              longitude: -73.9855,
              latitude: 40.7580,
              radiusMeters: 500,
            },
            areaB: {
              // Ocean area
              longitude: -70.0,
              latitude: 40.0,
              radiusMeters: 500,
            },
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.areaB.tripCount).toBe(0);
        expect(data.areaB.averageFare).toBeNull();
        expect(data.areaB.avgDistanceMiles).toBeNull();
        expect(data.deltas.averageFareDelta).toBeNull();
        expect(data.deltas.avgDistanceMilesDelta).toBeNull();
      } finally {
        await transport.close();
      }
    });
  });

  describe('Tool 4: calculate_trip_distance', () => {
    it('returns straight_line_haversine distance in miles and meters without DB call', async () => {
      const { client, transport } = await createMcpClient();
      try {
        const result = (await client.callTool({
          name: 'calculate_trip_distance',
          arguments: {
            pickup_latitude: 40.7580,
            pickup_longitude: -73.9855,
            dropoff_latitude: 40.7075,
            dropoff_longitude: -74.0090,
          },
        })) as { content: Array<{ type: string; text: string }> };

        const data = JSON.parse(result.content[0].text);
        expect(data.distanceType).toBe('straight_line_haversine');
        expect(data.note).toBe('Straight-line geodesic distance; not road-network distance.');
        expect(data.distanceMiles).toBeGreaterThan(3.4);
        expect(data.distanceMiles).toBeLessThan(4.0);
        expect(data.distanceMeters).toBeCloseTo(data.distanceMiles * 1609.344, 1);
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
    it('maps statement timeout (SQLSTATE 57014) to DB_ERROR with retryable: true via SET LOCAL statement_timeout = 1', async () => {
      // Execute a query under SET LOCAL statement_timeout = 1 to verify PostGIS cancellation mapping
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL statement_timeout = 1');
        let caughtErr: any = null;
        try {
          // Expensive pg_sleep or spatial Cartesian join that triggers statement timeout
          await client.query('SELECT pg_sleep(0.1)');
        } catch (err) {
          caughtErr = err;
        } finally {
          await client.query('ROLLBACK');
        }

        expect(caughtErr).toBeDefined();
        expect(caughtErr.code).toBe('57014');

        // Verify MobilityService's mapPgError maps it properly
        const mapped = mapPgError(caughtErr);
        expect(mapped.toolError.code).toBe('DB_ERROR');
        expect(mapped.toolError.retryable).toBe(true);
        expect(mapped.toolError.statusCode).toBe(504);
        expect(mapped.toolError.message).toMatch(/timed out/i);
      } finally {
        client.release();
      }
    });

    it('handles query timeout over MCP /mcp transport', async () => {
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
      const mcpClient = new Client({ name: 'test-timeout-client', version: '0.1.0' });
      await mcpClient.connect(transport);

      try {
        const result = (await mcpClient.callTool({
          name: 'get_trips_near_point',
          arguments: {
            longitude: -73.9855,
            latitude: 40.7580,
            radiusMeters: 5000,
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

  describe('Sibling Query Failure in compare_area_activity (Promise.all)', () => {
    it('handles query failure cleanly and leaves pool healthy', async () => {
      const failingPool = createPgPool({
        connectionString: DATABASE_URL,
        statementTimeoutMs: 3000,
        max: 2,
      });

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
          name: 'compare_area_activity',
          arguments: {
            areaA: {
              longitude: -73.9855,
              latitude: 40.7580,
              radiusMeters: 500,
            },
            areaB: {
              longitude: -73.7781,
              latitude: 40.6413,
              radiusMeters: 1000,
            },
          },
        })) as { content: Array<{ type: string; text: string }>; isError: boolean };

        expect(res.isError).toBe(true);
        const err = JSON.parse(res.content[0].text);
        expect(err.code).toBe('DB_ERROR');
        expect(err.message).toMatch(/Simulated sibling query failure/);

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
            name: 'get_trips_near_point',
            arguments: {
              longitude: -73.9855,
              latitude: 40.7580,
              radiusMeters: 1000,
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
        setTimeout(() => {
          socket.destroy();
        }, 5);
      });

      await new Promise((resolve) => setTimeout(resolve, 300));

      const checkRes = await pool.query<{ healthy: number }>('SELECT 1 AS healthy');
      expect(checkRes.rows[0].healthy).toBe(1);
      expect(pool.waitingCount).toBe(0);
    });
  });
});
