import {
  AdkMcpToolAdapter,
  toAdkParameterSchema,
} from '../../src/agents/adk-mcp-tool-adapter';
import { McpClientService } from '../../src/services/mcp-client.service';

type CallToolMock = jest.Mocked<Pick<McpClientService, 'callTool'>>;

function makeAdapter() {
  const callTool = jest.fn();
  const client = { callTool } as unknown as CallToolMock;
  return { adapter: new AdkMcpToolAdapter(client), callTool };
}

const fakeToolContext = {} as never;

describe('toAdkParameterSchema', () => {
  it('uppercases types and removes unsupported JSON Schema keywords', () => {
    const converted = toAdkParameterSchema({
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      additionalProperties: false,
      properties: {
        name: { type: 'string', minLength: 1 },
        count: { type: 'integer' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['name'],
    }) as Record<string, unknown>;

    expect(converted.type).toBe('OBJECT');
    expect(converted.$schema).toBeUndefined();
    expect(converted.additionalProperties).toBeUndefined();
    expect(converted.properties).toEqual({
      name: { type: 'STRING', minLength: 1 },
      count: { type: 'INTEGER' },
      tags: { type: 'ARRAY', items: { type: 'STRING' } },
    });
    expect(converted.required).toEqual(['name']);
  });

  it('drops JSON Schema keywords Gemini rejects, keeping inclusive bounds', () => {
    const converted = toAdkParameterSchema({
      type: 'object',
      properties: {
        distance: {
          type: 'number',
          exclusiveMinimum: 0,
          exclusiveMaximum: 500,
          minimum: 0,
          maximum: 500,
          multipleOf: 0.1,
        },
      },
      required: ['distance'],
    }) as { properties: Record<string, Record<string, unknown>> };

    expect(converted.properties.distance).toEqual({
      type: 'NUMBER',
      minimum: 0,
      maximum: 500,
    });
  });

  it('flattens allOf intersections into one object schema', () => {
    const converted = toAdkParameterSchema({
      allOf: [
        {
          type: 'object',
          properties: { a: { type: 'string' } },
          required: ['a'],
        },
        {
          type: 'object',
          properties: { b: { type: 'number' } },
          required: ['b'],
        },
      ],
    }) as Record<string, unknown>;

    expect(converted.allOf).toBeUndefined();
    expect(converted.type).toBe('OBJECT');
    expect(converted.properties).toEqual({
      a: { type: 'STRING' },
      b: { type: 'NUMBER' },
    });
    expect(converted.required).toEqual(['a', 'b']);
  });

  it('maps string enums to genai format:enum and keeps numeric enums described', () => {
    const converted = toAdkParameterSchema({
      type: 'object',
      properties: {
        verdict: { type: 'string', enum: ['NORMAL', 'ANOMALOUS'] },
        grid: { anyOf: [{ const: 0.005 }, { const: 0.01 }] },
      },
    }) as {
      properties: Record<string, Record<string, unknown>>;
    };

    expect(converted.properties.verdict).toEqual({
      type: 'STRING',
      format: 'enum',
      enum: ['NORMAL', 'ANOMALOUS'],
    });
    expect(converted.properties.grid.anyOf).toEqual([
      { description: 'Allowed value: 0.005' },
      { description: 'Allowed value: 0.01' },
    ]);
  });
});

describe('AdkMcpToolAdapter declarations', () => {
  it('converts an intersection-based analytics contract into a bounded declaration', () => {
    const { adapter } = makeAdapter();
    const declaration = adapter.getFunctionDeclaration('get_trip_summary');
    const parameters = declaration.parameters as {
      type: string;
      properties: Record<string, Record<string, unknown>>;
      required?: string[];
    };

    expect(declaration.name).toBe('get_trip_summary');
    expect(declaration.description).toContain('aggregate metrics');
    expect(parameters.type).toBe('OBJECT');
    expect(Object.keys(parameters.properties).sort()).toEqual([
      'endDate',
      'maxFare',
      'minFare',
      'passengerCount',
      'startDate',
      'traceId',
    ]);
    expect(parameters.required).toEqual(['startDate', 'endDate']);
    expect(parameters.properties.startDate.type).toBe('STRING');
    expect(parameters.properties.startDate.format).toBe('date-time');
    expect((parameters as Record<string, unknown>).allOf).toBeUndefined();
  });

  it('declares every tool in the Phase 1 catalogue', () => {
    const { adapter } = makeAdapter();
    for (const name of [
      'get_trips_near_point',
      'get_pickup_hotspots',
      'compare_area_activity',
      'calculate_trip_distance',
      'get_trip_summary',
      'compare_time_periods',
      'get_fare_distribution',
      'get_top_pickup_areas',
      'get_trip_cohort',
      'estimate_fare',
      'get_model_info',
      'explain_fare_estimate',
      'score_fare_anomaly',
    ]) {
      const declaration = adapter.getFunctionDeclaration(name);
      expect(declaration.name).toBe(name);
      expect(declaration.parameters?.type).toBe('OBJECT');
      expect(JSON.stringify(declaration.parameters)).not.toMatch(
        /exclusiveMinimum|exclusiveMaximum|multipleOf/,
      );
    }
  });
});

describe('AdkMcpToolAdapter execution', () => {
  it('creates a FunctionTool that validates args and calls the bound MCP server', async () => {
    const { adapter, callTool } = makeAdapter();
    callTool.mockResolvedValue({
      dataset: 'synthetic_25k.csv',
      unit: 'USD',
      searchRadiusMeters: 500,
      tripCount: 42,
      averageFare: 16.5,
    });

    const tool = adapter.createTool('get_trips_near_point');
    expect(tool.name).toBe('get_trips_near_point');
    expect(tool.description).toContain('radius');

    const result = await tool.runAsync({
      args: {
        traceId: 'trace-1',
        latitude: 40.758,
        longitude: -73.9855,
      },
      toolContext: fakeToolContext,
    });

    expect(result).toEqual(expect.objectContaining({ tripCount: 42 }));
    expect(callTool).toHaveBeenCalledWith(
      'mobility',
      'get_trips_near_point',
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        traceId: 'trace-1',
        latitude: 40.758,
        longitude: -73.9855,
        radiusMeters: 500,
        includeTrips: false,
      }),
    );
  });

  it('rejects invalid arguments before touching MCP', async () => {
    const { adapter, callTool } = makeAdapter();
    const tool = adapter.createTool('get_trips_near_point');

    await expect(
      tool.runAsync({
        args: { traceId: 'trace-bad', latitude: 999, longitude: -73.9855 },
        toolContext: fakeToolContext,
      }),
    ).rejects.toThrow(/VALIDATION_ERROR/);

    expect(callTool).not.toHaveBeenCalled();
  });

  it('rejects unknown tool names instead of exposing a generic call surface', () => {
    const { adapter } = makeAdapter();
    expect(() => adapter.createTool('execute_sql')).toThrow('Unknown MCP tool');
    expect(() => adapter.createTool('run_shell')).toThrow('Unknown MCP tool');
  });

  it('creates exactly the tools assigned to a specialist', () => {
    const { adapter } = makeAdapter();
    const tools = adapter.createTools([
      'estimate_fare',
      'get_model_info',
    ]);
    expect(tools.map((tool) => tool.name)).toEqual(['estimate_fare', 'get_model_info']);
  });
});
