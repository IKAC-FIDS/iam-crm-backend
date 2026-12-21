import { readFileSync } from 'node:fs';
import { EXECUTION_PERMISSIONS } from '../src/execution/execution-permissions';

const doc = JSON.parse(readFileSync('openapi/openapi.json', 'utf8'));
describe('Execution public contract', () => {
  it('publishes the execution endpoints under their own authenticated namespace', () => {
    const operations = Object.entries(doc.paths)
      .filter(([path]) => path.startsWith('/api/execution/'))
      .flatMap(([, item]) => Object.values(item as object));
    expect(operations).toHaveLength(23);
    for (const operation of operations as any[]) {
      expect(operation.security).toEqual([{ bearerAuth: [] }]);
      expect(operation.tags).toEqual(['Execution']);
    }
  });
  it('documents independent pipeline and case revisions and enum values', () => {
    const schemas = doc.components.schemas;
    expect(schemas.UpdateExecutionPipelineDto.required).toContain('expectedRevision');
    expect(schemas.UpdateExecutionCaseDto.required).toContain('expectedRevision');
    expect(schemas.CreateExecutionCaseDto.properties.priority.enum).toEqual(['LOW', 'MEDIUM', 'HIGH', 'STRATEGIC']);
    expect(schemas.ExecutionCaseStatusDto.properties.status.enum).toEqual(['ACTIVE', 'ON_HOLD']);
    expect(schemas.CreateExecutionCaseDto.properties.opportunityId.format).toBe('uuid');
  });
  it('documents typed responses without publishing the sales financial model', () => {
    const schemas = doc.components.schemas;
    expect(schemas.ExecutionCaseResponse.properties.opportunity.$ref).toBe('#/components/schemas/ExecutionOpportunitySummary');
    expect(Object.keys(schemas.ExecutionOpportunitySummary.properties)).toEqual(['company', 'id', 'title']);
    expect(JSON.stringify(doc.paths['/api/execution/cases'].get.responses['200'])).toContain('ExecutionCaseResponse');
  });
  it('keeps task pagination distinct from total-count pagination', () => {
    const serialized = JSON.stringify(doc.paths['/api/execution/cases/{id}/tasks'].get.responses['200']);
    expect(serialized).toContain('ExecutionLinkedTaskSummary');
    expect(serialized).toContain('hasNext');
    expect(serialized).not.toContain('PaginationMeta');
  });
  it('seeds all execution permission names in the additive migration', () => {
    const sql = readFileSync('prisma/migrations/20261221120000_execution_workflows/migration.sql', 'utf8');
    for (const permission of EXECUTION_PERMISSIONS) expect(sql).toContain(`'${permission.action}'`);
    expect(sql).toContain('r."scope" = \'SYSTEM\'');
    expect(sql).toContain('r."code" = \'ADMIN\'');
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM|TRUNCATE/);
    expect(sql).toContain('FOREIGN KEY ("stageId", "pipelineId", "organizationId")');
    expect(sql).toContain('FOREIGN KEY ("taskId", "organizationId")');
  });
});
