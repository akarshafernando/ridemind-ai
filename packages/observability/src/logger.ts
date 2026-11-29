export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogStatus = 'started' | 'completed' | 'failed' | 'skipped';

/** Context fields shared by Node processes. Unset fields are omitted, never
 * replaced with placeholders. Full payloads and secrets are never accepted. */
export interface LogFields {
  request_id?: string;
  trace_id?: string;
  investigation_id?: string;
  job_id?: string;
  agent_name?: string;
  tool_name?: string;
  model_version?: string;
  duration_ms?: number;
  http_status?: number;
  status?: LogStatus;
  error_code?: string;
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
}

export type LoggerFn = (message: string, fields?: LogFields) => void;

export interface Logger {
  debug: LoggerFn;
  info: LoggerFn;
  warn: LoggerFn;
  error: LoggerFn;
}

function omitEmpty(fields: LogFields): LogFields {
  return Object.fromEntries(
    Object.entries(fields).filter(
      ([, value]) => value !== undefined && value !== null,
    ),
  ) as LogFields;
}

/**
 * Creates a component-scoped structured logger that emits one JSON object per
 * stdout line. Callers supply only identifiers and bounded metadata; tool
 * inputs, outputs and credentials are deliberately outside this contract.
 */
export function createLogger(component: string): Logger {
  const emit = (level: LogLevel, message: string, fields: LogFields = {}) => {
    const entry = {
      ts: new Date().toISOString(),
      level,
      component,
      ...omitEmpty(fields),
      message,
    };
    process.stdout.write(`${JSON.stringify(entry)}\n`);
  };

  return {
    debug: (message, fields) => emit('debug', message, fields),
    info: (message, fields) => emit('info', message, fields),
    warn: (message, fields) => emit('warn', message, fields),
    error: (message, fields) => emit('error', message, fields),
  };
}
