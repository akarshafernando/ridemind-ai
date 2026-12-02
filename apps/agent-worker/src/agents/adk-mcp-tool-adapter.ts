import { BaseTool, FunctionTool } from '@google/adk';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { McpClientService } from '../services/mcp-client.service';
import { getMcpTool, McpToolName } from './mcp-tool-registry';

type JsonRecord = Record<string, unknown>;

export interface AdkFunctionDeclaration {
  name: string;
  description: string;
  parameters?: JsonRecord;
  response?: JsonRecord;
}

/**
 * Structural view of the ADK `FunctionTool` constructor.
 *
 * ADK's public types reference its own bundled Zod v4 types. The adapter
 * deliberately passes a plain genai-style schema instead, so the worker's Zod
 * v3 contracts and ADK's Zod v4 runtime stay decoupled (design §5.1). Argument
 * validation is performed here with the original contract schema.
 */
type AdkFunctionToolConstructor = new (options: {
  name: string;
  description: string;
  parameters?: JsonRecord;
  response?: JsonRecord;
  execute: (input: unknown) => Promise<unknown>;
}) => BaseTool;

const AdkFunctionTool = FunctionTool as unknown as AdkFunctionToolConstructor;

const contractToJsonSchema = zodToJsonSchema as unknown as (
  schema: unknown,
  options: { target: 'openApi3'; $refStrategy: 'none' },
) => JsonRecord;

const GENAI_TYPE_MAP: Record<string, string> = {
  object: 'OBJECT',
  array: 'ARRAY',
  string: 'STRING',
  number: 'NUMBER',
  integer: 'INTEGER',
  boolean: 'BOOLEAN',
  null: 'NULL',
};

/**
 * Keywords accepted by the genai `Schema` proto.
 *
 * JSON Schema emits extra validation keywords that Gemini does not recognise —
 * notably `exclusiveMinimum`/`exclusiveMaximum` from Zod's `.gt()`/`.lt()`,
 * which make the API reject the entire request with
 * "Unknown name \"exclusiveMinimum\"". Those constraints are still enforced by
 * the contract's Zod schema at call time, so the wire schema only needs the
 * declarative shape and the inclusive bounds.
 */
const GENAI_SCHEMA_KEYS = new Set([
  'type',
  'format',
  'title',
  'description',
  'nullable',
  'enum',
  'maxItems',
  'minItems',
  'properties',
  'required',
  'items',
  'anyOf',
  'default',
  'example',
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'minProperties',
  'maxProperties',
  'pattern',
  'propertyOrdering',
]);

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Flattens `allOf` produced by Zod intersections into one object schema.
 * Gemini's Schema supports `anyOf` but not `allOf`, and the MCP analytics /
 * mobility contracts are intersections.
 */
function mergeAllOf(node: JsonRecord): JsonRecord {
  if (!Array.isArray(node.allOf)) {
    return node;
  }
  const merged: JsonRecord = { ...node };
  const parts = (node.allOf as unknown[]).filter(isRecord);
  delete merged.allOf;

  const properties: JsonRecord = isRecord(node.properties) ? { ...node.properties } : {};
  const required = new Set<string>(
    Array.isArray(node.required) ? (node.required as string[]) : [],
  );

  for (const part of parts) {
    const flattened = mergeAllOf(part);
    if (isRecord(flattened.properties)) {
      Object.assign(properties, flattened.properties);
    }
    if (Array.isArray(flattened.required)) {
      for (const key of flattened.required as string[]) {
        required.add(key);
      }
    }
  }

  merged.type = node.type ?? 'object';
  if (Object.keys(properties).length > 0) {
    merged.properties = properties;
  }
  if (required.size > 0) {
    merged.required = [...required];
  }
  return merged;
}

/**
 * Converts JSON Schema (OpenAPI 3 flavour) to the genai `Schema` dialect ADK
 * exposes to Gemini: uppercase types, no `additionalProperties`, string enums
 * expressed with `format: "enum"`, and numeric enums described in prose while
 * remaining enforced by Zod at call time.
 */
export function toAdkParameterSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map((item) => toAdkParameterSchema(item));
  }
  if (!isRecord(schema)) {
    return schema;
  }

  const source = Array.isArray(schema.allOf) ? mergeAllOf(schema) : schema;
  const output: JsonRecord = {};

  for (const [key, value] of Object.entries(source)) {
    if (
      key === '$schema' ||
      key === 'additionalProperties' ||
      key === '$ref' ||
      key === 'definitions' ||
      key === 'patternProperties'
    ) {
      continue;
    }

    if (key === 'type') {
      if (Array.isArray(value)) {
        const nonNull = value.filter((entry) => entry !== 'null');
        if (value.includes('null')) {
          output.nullable = true;
        }
        if (nonNull.length === 1 && typeof nonNull[0] === 'string') {
          output.type = GENAI_TYPE_MAP[nonNull[0]] ?? nonNull[0].toUpperCase();
        }
        continue;
      }
      if (typeof value === 'string') {
        output.type = GENAI_TYPE_MAP[value] ?? value.toUpperCase();
      }
      continue;
    }

    if (key === 'const') {
      if (typeof value === 'string') {
        output.type = 'STRING';
        output.format = 'enum';
        output.enum = [value];
      } else {
        output.description = `Allowed value: ${String(value)}`;
      }
      continue;
    }

    if (key === 'enum' && Array.isArray(value)) {
      if (value.every((entry) => typeof entry === 'string')) {
        output.type = output.type ?? 'STRING';
        output.format = 'enum';
        output.enum = value;
      } else {
        const allowed = value.map((entry) => String(entry)).join(', ');
        output.description = [output.description, `Allowed values: ${allowed}`]
          .filter(Boolean)
          .join(' ');
      }
      continue;
    }

    if (key === 'oneOf' && Array.isArray(value)) {
      output.anyOf = value.map((entry) => toAdkParameterSchema(entry));
      continue;
    }

    if (key === 'anyOf' && Array.isArray(value)) {
      output.anyOf = value.map((entry) => toAdkParameterSchema(entry));
      continue;
    }

    if (key === 'properties' && isRecord(value)) {
      output.properties = Object.fromEntries(
        Object.entries(value).map(([prop, propSchema]) => [
          prop,
          toAdkParameterSchema(propSchema),
        ]),
      );
      continue;
    }

    if (key === 'items') {
      output.items = toAdkParameterSchema(value);
      continue;
    }

    if (!GENAI_SCHEMA_KEYS.has(key)) {
      continue;
    }

    output[key] = isRecord(value) || Array.isArray(value) ? toAdkParameterSchema(value) : value;
  }

  return output;
}

/**
 * Converts `@ridemind/contracts` MCP tool definitions into ADK `FunctionTool`
 * instances backed by `McpClientService`.
 *
 * The adapter never exposes a generic call surface: tool names are looked up
 * in the static registry and the original Zod schema validates both arguments
 * and (through `McpClientService`) the MCP response.
 */
export class AdkMcpToolAdapter {
  constructor(
    private readonly mcpClient: Pick<McpClientService, 'callTool'>,
  ) {}

  getFunctionDeclaration(toolName: string): AdkFunctionDeclaration {
    const definition = getMcpTool(toolName);
    return {
      name: definition.name,
      description: definition.description,
      parameters: toAdkParameterSchema(
        contractToJsonSchema(definition.inputSchema, {
          target: 'openApi3',
          $refStrategy: 'none',
        }),
      ) as JsonRecord,
      response: toAdkParameterSchema(
        contractToJsonSchema(definition.outputSchema, {
          target: 'openApi3',
          $refStrategy: 'none',
        }),
      ) as JsonRecord,
    };
  }

  createTool(toolName: string): BaseTool {
    const definition = getMcpTool(toolName);
    const declaration = this.getFunctionDeclaration(toolName);

    return new AdkFunctionTool({
      name: declaration.name,
      description: declaration.description,
      parameters: declaration.parameters,
      response: declaration.response,
      execute: async (input: unknown) => {
        const parsedInput = definition.inputSchema.safeParse(input);
        if (!parsedInput.success) {
          throw new Error(
            `VALIDATION_ERROR [${definition.name}]: ${parsedInput.error.message}`,
          );
        }

        return this.mcpClient.callTool(
          definition.server,
          definition.name,
          definition.inputSchema,
          definition.outputSchema,
          parsedInput.data,
        );
      },
    });
  }

  createTools(toolNames: readonly string[]): BaseTool[] {
    return toolNames.map((toolName) => this.createTool(toolName));
  }

  createToolsForSpecialist(toolNames: readonly McpToolName[]): BaseTool[] {
    return this.createTools(toolNames);
  }
}
