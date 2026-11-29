import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as databaseExports from '../src/index';

const repoRoot = path.resolve(__dirname, '../../..');

const destructiveSources = [
  'apps/mcp-servers/analytics/test/integration/analytics-mcp.spec.ts',
  'apps/mcp-servers/mobility/test/integration/mobility-mcp.spec.ts',
  'apps/mcp-servers/memory/test/integration/memory-mcp.spec.ts',
  'apps/api/test/investigations.e2e-spec.ts',
  'packages/database/test/memory-repository.spec.ts',
  'packages/database/scripts/inject-stale-investigation.ts',
];

function read(relativePath: string): string {
  return readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

describe('destructive test isolation contract', () => {
  it('does not export the old dev-DB guard', () => {
    expect(Object.keys(databaseExports)).not.toContain('assertSafeTestDatabase');
  });

  it('exposes a db:test:setup script that prepares the isolated database', () => {
    const rootScripts = JSON.parse(read('package.json')) as {
      scripts: Record<string, string>;
    };
    const dbScripts = JSON.parse(read('packages/database/package.json')) as {
      scripts: Record<string, string>;
    };

    expect(rootScripts.scripts['db:test:setup']).toMatch(/db:test:setup/);
    expect(dbScripts.scripts['db:test:setup']).toMatch(/prepare-test-db/);
  });

  it('documents TEST_DATABASE_URL in .env.example', () => {
    expect(read('.env.example')).toMatch(/^TEST_DATABASE_URL=.*\/ridemind_test\?schema=public$/m);
  });

  const urlConsumers = destructiveSources.filter(
    (file) => file !== 'packages/database/test/memory-repository.spec.ts',
  );

  it.each(destructiveSources)('%s uses only the guarded test database', (file) => {
    const source = read(file);
    expect(source).not.toMatch(/assertSafeTestDatabase/);
    expect(source).not.toMatch(/process\.env\.DATABASE_URL/);
    expect(source).not.toMatch(/\/ridemind\?schema=public/);
    expect(source).toMatch(/createTestPgPool/);
    expect(source).toMatch(/assertSafeDestructiveTestDatabase/);
  });

  it.each(urlConsumers)('%s resolves service URLs from getTestDatabaseUrl()', (file) => {
    expect(read(file)).toMatch(/getTestDatabaseUrl/);
  });

  it('injects the test Prisma client into in-process API services', () => {
    const e2e = read('apps/api/test/investigations.e2e-spec.ts');
    expect(e2e).toMatch(/overrideProvider\(PRISMA_CLIENT\)/);
    expect(e2e).toMatch(
      /new PrismaClient\(\{\s*datasources: \{ db: \{ url: TEST_DATABASE_URL \} \}/,
    );

    const provider = read('apps/api/src/common/database/prisma-client.provider.ts');
    expect(provider).toMatch(/export const PRISMA_CLIENT/);
    expect(read('apps/api/src/investigations/investigations.service.ts')).toMatch(
      /@Inject\(PRISMA_CLIENT\)/,
    );
    expect(read('apps/api/src/health/health.controller.ts')).toMatch(
      /@Inject\(PRISMA_CLIENT\)/,
    );
  });

  it('injects the test Prisma client into the in-process worker', () => {
    const e2e = read('apps/api/test/investigations.e2e-spec.ts');
    expect(e2e).toMatch(
      /new InvestigationProcessor\(mcpClient, undefined, prisma\)/,
    );
    expect(read('apps/agent-worker/src/processors/investigation.processor.ts')).toMatch(
      /prisma\?: PrismaClient/,
    );
  });
});
