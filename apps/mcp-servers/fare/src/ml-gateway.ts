import {
  EstimateFareInput,
  EstimateFareOutput,
  EstimateFareOutputSchema,
  ExplainFareEstimateInput,
  ExplainFareEstimateOutput,
  ExplainFareEstimateOutputSchema,
  GetModelInfoOutput,
  GetModelInfoOutputSchema,
  McpToolError,
  ScoreFareAnomalyInput,
  ScoreFareAnomalyOutput,
  ScoreFareAnomalyOutputSchema,
  haversineDistanceMiles,
} from '@ridemind/contracts';

export class McpDomainError extends Error {
  constructor(public readonly toolError: McpToolError) {
    super(toolError.message);
    this.name = 'McpDomainError';
  }
}

export class MlGateway {
  constructor(
    private readonly mlServiceUrl: string,
    private readonly mlTimeoutMs: number,
  ) {}

  async estimateFare(input: EstimateFareInput): Promise<EstimateFareOutput> {
    const distanceMiles =
      input.trip_distance_miles ??
      haversineDistanceMiles(
        input.pickup_latitude,
        input.pickup_longitude,
        input.dropoff_latitude,
        input.dropoff_longitude,
      );

    if (!Number.isFinite(distanceMiles) || distanceMiles <= 0 || distanceMiles > 500) {
      throw new McpDomainError({
        code: 'VALIDATION_ERROR',
        retryable: false,
        statusCode: 400,
        message: `Computed trip_distance_miles (${distanceMiles}) must be > 0 and <= 500`,
      });
    }

    const payload = {
      pickup_latitude: input.pickup_latitude,
      pickup_longitude: input.pickup_longitude,
      dropoff_latitude: input.dropoff_latitude,
      dropoff_longitude: input.dropoff_longitude,
      pickup_datetime: input.pickup_datetime,
      passenger_count: input.passenger_count,
      trip_distance_miles: distanceMiles,
    };

    const raw = await this.fetchJson('/v1/predict/fare', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const parsed = EstimateFareOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new McpDomainError({
        code: 'RESPONSE_VALIDATION_ERROR',
        retryable: false,
        statusCode: 502,
        message: `Invalid ML /v1/predict/fare response: ${parsed.error.message}`,
      });
    }

    return parsed.data;
  }

  async getModelInfo(): Promise<GetModelInfoOutput> {
    const raw = await this.fetchJson('/v1/models/info', { method: 'GET' });

    const parsed = GetModelInfoOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new McpDomainError({
        code: 'RESPONSE_VALIDATION_ERROR',
        retryable: false,
        statusCode: 502,
        message: `Invalid ML /v1/models/info response: ${parsed.error.message}`,
      });
    }

    return parsed.data;
  }

  async explainFare(input: ExplainFareEstimateInput): Promise<ExplainFareEstimateOutput> {
    const { traceId: _traceId, ...payload } = input;
    const raw = await this.fetchJson('/v1/explain/fare', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const parsed = ExplainFareEstimateOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new McpDomainError({
        code: 'RESPONSE_VALIDATION_ERROR',
        retryable: false,
        statusCode: 502,
        message: `Invalid ML /v1/explain/fare response: ${parsed.error.message}`,
      });
    }
    return parsed.data;
  }

  async scoreAnomalies(input: ScoreFareAnomalyInput): Promise<ScoreFareAnomalyOutput> {
    const { traceId: _traceId, ...payload } = input;
    const raw = await this.fetchJson('/v1/anomalies/score', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const parsed = ScoreFareAnomalyOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new McpDomainError({
        code: 'RESPONSE_VALIDATION_ERROR',
        retryable: false,
        statusCode: 502,
        message: `Invalid ML /v1/anomalies/score response: ${parsed.error.message}`,
      });
    }
    return parsed.data;
  }

  async checkHealth(): Promise<{ healthy: boolean; error?: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1000);
    try {
      const res = await fetch(`${this.mlServiceUrl}/health`, {
        method: 'GET',
        signal: controller.signal,
      });
      if (!res.ok) {
        return { healthy: false, error: `HTTP ${res.status}` };
      }
      return { healthy: true };
    } catch (err) {
      return {
        healthy: false,
        error: err instanceof Error ? err.message : 'Unknown error',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchJson(path: string, init: RequestInit): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.mlTimeoutMs);

    let res: Response;
    try {
      res = await fetch(`${this.mlServiceUrl}${path}`, {
        ...init,
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      if (
        (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) ||
        controller.signal.aborted
      ) {
        throw new McpDomainError({
          code: 'UPSTREAM_TIMEOUT',
          retryable: true,
          statusCode: 504,
          message: `ML service request timed out after ${this.mlTimeoutMs}ms`,
        });
      }
      throw new McpDomainError({
        code: 'UPSTREAM_5XX',
        retryable: true,
        statusCode: 503,
        message: `ML service request failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      if (res.status === 429 || res.status >= 500) {
        throw new McpDomainError({
          code: 'UPSTREAM_5XX',
          retryable: true,
          statusCode: res.status,
          message: `ML service returned ${res.status}${detail ? `: ${detail}` : ''}`,
        });
      }
      throw new McpDomainError({
        code: 'UPSTREAM_4XX',
        retryable: false,
        statusCode: res.status,
        message: `ML service returned ${res.status}${detail ? `: ${detail}` : ''}`,
      });
    }

    try {
      return await res.json();
    } catch (err) {
      throw new McpDomainError({
        code: 'RESPONSE_VALIDATION_ERROR',
        retryable: false,
        statusCode: 502,
        message: `ML service returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }
}
