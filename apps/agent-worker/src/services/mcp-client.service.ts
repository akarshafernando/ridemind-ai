import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { UnrecoverableError } from 'bullmq';
import { z } from 'zod';
import {
  EstimateFareInput,
  EstimateFareInputSchema,
  EstimateFareOutput,
  EstimateFareOutputSchema,
  GetTripsNearPointInput,
  GetTripsNearPointInputSchema,
  GetTripsNearPointOutput,
  GetTripsNearPointOutputSchema,
  McpToolError,
  McpToolErrorSchema,
} from '@ridemind/contracts';

export type GetTripsNearPointInputParams = z.input<typeof GetTripsNearPointInputSchema>;
export type EstimateFareInputParams = z.input<typeof EstimateFareInputSchema>;

export interface McpClientConfig {
  fareMcpUrl?: string;
  mobilityMcpUrl?: string;
  mcpAuthToken?: string;
  timeoutMs?: number;
}

export class McpClientService {
  private readonly fareMcpUrl: string;
  private readonly mobilityMcpUrl: string;
  private readonly mcpAuthToken: string;
  private readonly timeoutMs: number;

  private fareClient: Client | null = null;
  private fareTransport: StreamableHTTPClientTransport | null = null;
  private mobilityClient: Client | null = null;
  private mobilityTransport: StreamableHTTPClientTransport | null = null;

  constructor(config: McpClientConfig = {}) {
    this.fareMcpUrl = config.fareMcpUrl ?? process.env.FARE_MCP_URL ?? 'http://127.0.0.1:3001/mcp';
    this.mobilityMcpUrl =
      config.mobilityMcpUrl ?? process.env.MOBILITY_MCP_URL ?? 'http://127.0.0.1:3003/mcp';
    this.mcpAuthToken = config.mcpAuthToken ?? process.env.MCP_AUTH_TOKEN ?? '';
    const rawTimeout = config.timeoutMs ?? parseInt(process.env.MCP_TIMEOUT_MS ?? '5000', 10);
    this.timeoutMs = Number.isInteger(rawTimeout) && rawTimeout > 0 ? rawTimeout : 5000;
  }

  private async getFareClient(): Promise<Client> {
    if (this.fareClient) {
      return this.fareClient;
    }
    const headers: Record<string, string> = {};
    if (this.mcpAuthToken.trim().length > 0) {
      headers['x-mcp-token'] = this.mcpAuthToken;
    }

    const transport = new StreamableHTTPClientTransport(new URL(this.fareMcpUrl), {
      requestInit: { headers },
    });
    const client = new Client({ name: 'agent-worker-fare-client', version: '0.1.0' });
    try {
      await client.connect(transport);
      this.fareClient = client;
      this.fareTransport = transport;
      return client;
    } catch (err) {
      this.fareClient = null;
      this.fareTransport = null;
      throw err;
    }
  }

  private async getMobilityClient(): Promise<Client> {
    if (this.mobilityClient) {
      return this.mobilityClient;
    }
    const headers: Record<string, string> = {};
    if (this.mcpAuthToken.trim().length > 0) {
      headers['x-mcp-token'] = this.mcpAuthToken;
    }

    const transport = new StreamableHTTPClientTransport(new URL(this.mobilityMcpUrl), {
      requestInit: { headers },
    });
    const client = new Client({ name: 'agent-worker-mobility-client', version: '0.1.0' });
    try {
      await client.connect(transport);
      this.mobilityClient = client;
      this.mobilityTransport = transport;
      return client;
    } catch (err) {
      this.mobilityClient = null;
      this.mobilityTransport = null;
      throw err;
    }
  }

  private resetFareClient(): void {
    if (this.fareTransport) {
      try {
        void this.fareTransport.close();
      } catch {
        // ignore
      }
    }
    this.fareClient = null;
    this.fareTransport = null;
  }

  private resetMobilityClient(): void {
    if (this.mobilityTransport) {
      try {
        void this.mobilityTransport.close();
      } catch {
        // ignore
      }
    }
    this.mobilityClient = null;
    this.mobilityTransport = null;
  }

  private parseToolResponse<T>(
    rawResult: unknown,
    schema: { parse: (val: unknown) => T },
  ): T {
    const result = rawResult as CallToolResult;
    if (result.isError) {
      const errorText = result.content?.[0]?.type === 'text' ? result.content[0].text : '';
      let parsedToolError: McpToolError | null = null;
      try {
        const json = JSON.parse(errorText);
        const parsed = McpToolErrorSchema.safeParse(json);
        if (parsed.success) {
          parsedToolError = parsed.data;
        }
      } catch {
        // Not valid JSON
      }

      if (parsedToolError) {
        if (!parsedToolError.retryable) {
          throw new UnrecoverableError(
            `MCP Non-retryable error [${parsedToolError.code}]: ${parsedToolError.message}`,
          );
        }
        // retryable === true: throw standard Error to trigger BullMQ retry
        throw new Error(`MCP Retryable error [${parsedToolError.code}]: ${parsedToolError.message}`);
      }

      // Safe fallback: if isError: true content is not valid McpToolError JSON, wrap in UnrecoverableError
      throw new UnrecoverableError(`MCP tool error: ${errorText || 'Unknown MCP tool error'}`);
    }

    const text = result.content?.[0]?.type === 'text' ? result.content[0].text : '';
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(text);
    } catch (err) {
      throw new UnrecoverableError(`RESPONSE_VALIDATION_ERROR: Malformed JSON from MCP tool: ${String(err)}`);
    }

    try {
      return schema.parse(parsedJson);
    } catch (err) {
      throw new UnrecoverableError(`RESPONSE_VALIDATION_ERROR: Output schema mismatch: ${String(err)}`);
    }
  }

  private mapCallError(err: unknown, resetClient: () => void): never {
    if (err instanceof UnrecoverableError) {
      throw err;
    }

    const message = err instanceof Error ? err.message : String(err);

    // JSON-RPC -32602 (Invalid params)
    if (message.includes('-32602') || message.includes('Invalid params')) {
      throw new UnrecoverableError(`VALIDATION_ERROR: ${message}`);
    }

    // HTTP 401 Unauthorized
    if (message.includes('401') || message.includes('Unauthorized')) {
      throw new UnrecoverableError(`UNAUTHORIZED: ${message}`);
    }

    // Transport failure, connection refused, or timeout -> reset client for lazy reconnect on next attempt
    resetClient();
    throw err;
  }

  async getTripsNearPoint(input: GetTripsNearPointInputParams): Promise<GetTripsNearPointOutput> {
    const parsedInput = GetTripsNearPointInputSchema.safeParse(input);
    if (!parsedInput.success) {
      throw new UnrecoverableError(`VALIDATION_ERROR: ${parsedInput.error.message}`);
    }

    try {
      const client = await this.getMobilityClient();

      const callPromise = client.callTool({
        name: 'get_trips_near_point',
        arguments: parsedInput.data,
      });

      let timeoutTimer: NodeJS.Timeout | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutTimer = setTimeout(() => {
          reject(new Error(`MCP request to mobility timed out after ${this.timeoutMs}ms`));
        }, this.timeoutMs);
      });

      const rawResult = await Promise.race([
        callPromise.finally(() => clearTimeout(timeoutTimer)),
        timeoutPromise,
      ]);

      return this.parseToolResponse(rawResult, GetTripsNearPointOutputSchema);
    } catch (err) {
      this.mapCallError(err, () => this.resetMobilityClient());
    }
  }

  async estimateFare(input: EstimateFareInputParams): Promise<EstimateFareOutput> {
    const parsedInput = EstimateFareInputSchema.safeParse(input);
    if (!parsedInput.success) {
      throw new UnrecoverableError(`VALIDATION_ERROR: ${parsedInput.error.message}`);
    }

    try {
      const client = await this.getFareClient();

      const callPromise = client.callTool({
        name: 'estimate_fare',
        arguments: parsedInput.data,
      });

      let timeoutTimer: NodeJS.Timeout | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutTimer = setTimeout(() => {
          reject(new Error(`MCP request to fare timed out after ${this.timeoutMs}ms`));
        }, this.timeoutMs);
      });

      const rawResult = await Promise.race([
        callPromise.finally(() => clearTimeout(timeoutTimer)),
        timeoutPromise,
      ]);

      return this.parseToolResponse(rawResult, EstimateFareOutputSchema);
    } catch (err) {
      this.mapCallError(err, () => this.resetFareClient());
    }
  }

  async close(): Promise<void> {
    this.resetFareClient();
    this.resetMobilityClient();
  }
}
