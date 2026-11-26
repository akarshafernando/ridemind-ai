import { Injectable, Logger } from '@nestjs/common';
import { components } from '@ridemind/contracts';

export type FarePredictionRequest =
  components['schemas']['FarePredictionRequest'];
export type FarePredictionResponse =
  components['schemas']['FarePredictionResponse'];

/**
 * Error thrown when the ML service returns an HTTP 5xx response.
 * Classified as retryable: BullMQ will retry up to the configured attempt
 * limit with exponential backoff.
 */
export class MlServiceError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'MlServiceError';
  }
}

/**
 * Error thrown for HTTP 4xx responses from the ML service.
 * Classified as non-retryable: the caller should wrap this in an
 * UnrecoverableError to halt BullMQ retries immediately.
 */
export class MlClientError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'MlClientError';
  }
}

@Injectable()
export class MlClientService {
  private readonly logger = new Logger(MlClientService.name);
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor() {
    this.baseUrl = process.env.ML_SERVICE_URL ?? 'http://localhost:8000';
    this.timeoutMs = process.env.ML_TIMEOUT_MS
      ? parseInt(process.env.ML_TIMEOUT_MS, 10)
      : 3000;
  }

  /**
   * Calls POST /predict/fare on the FastAPI ML stub.
   *
   * Timeout behaviour: uses AbortController with ML_TIMEOUT_MS (default 3000ms,
   * lowered to 500ms in test environments). A timeout surfaces as a retryable
   * error in the processor.
   *
   * 5xx responses → MlServiceError (retryable).
   * 4xx responses → MlClientError (non-retryable).
   */
  async predictFare(
    payload: FarePredictionRequest,
  ): Promise<FarePredictionResponse> {
    const url = `${this.baseUrl}/predict/fare`;

    this.logger.debug(
      `Calling ML service: POST ${url} (timeout ${this.timeoutMs}ms)`,
    );

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err: unknown) {
      clearTimeout(timer);
      // AbortError → timeout, any other network error
      const message =
        err instanceof Error ? err.message : 'Unknown network error';
      throw new MlServiceError(0, `ML service unreachable: ${message}`);
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 500) {
      const body = await response.text().catch(() => '');
      throw new MlServiceError(
        response.status,
        `ML service returned ${response.status}: ${body}`,
      );
    }

    if (response.status >= 400) {
      const body = await response.text().catch(() => '');
      throw new MlClientError(
        response.status,
        `ML service client error ${response.status}: ${body}`,
      );
    }

    const data = (await response.json()) as FarePredictionResponse;
    this.logger.debug(
      `ML service responded: model_version=${data.model_version}, base_fare=${data.base_fare}`,
    );
    return data;
  }
}
