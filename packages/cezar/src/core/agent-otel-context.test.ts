import { describe, expect, it } from 'vitest';
import { agentOtelContextEnv } from './agent-otel-context.ts';

/** spec 2026-12-08-agent-otel-task-context: cezar labels an agent's own OTel exports with its task. */
describe('agentOtelContextEnv', () => {
  const ctx = { taskId: 'a1b2c3d4', projectId: 'loyai', repo: 'acme/loyai', issue: 612, workflow: 'fix-issue', step: 'work', branch: 'cez/612-sync' };

  it('adds nothing unless CEZ_AGENT_OTEL_CONTEXT is on', () => {
    expect(agentOtelContextEnv(ctx, {})).toEqual({});
    expect(agentOtelContextEnv(ctx, { CEZ_AGENT_OTEL_CONTEXT: '0' })).toEqual({});
    expect(agentOtelContextEnv(ctx, { CEZ_AGENT_OTEL_CONTEXT: 'false' })).toEqual({});
  });

  it('sets the run identifiers under cezar.*, ordinary values verbatim', () => {
    expect(agentOtelContextEnv(ctx, { CEZ_AGENT_OTEL_CONTEXT: '1' })).toEqual({
      OTEL_RESOURCE_ATTRIBUTES:
        'cezar.task_id=a1b2c3d4,cezar.project=loyai,cezar.repo=acme/loyai,cezar.issue=612,cezar.workflow=fix-issue,cezar.step=work,cezar.branch=cez/612-sync',
    });
  });

  it('a value with , = % or spaces stays one attribute (only those are encoded)', () => {
    const env = agentOtelContextEnv({ taskId: 't', branch: 'a,b=c', workflow: 'my flow 100%', step: 'fäx' }, { CEZ_AGENT_OTEL_CONTEXT: '1' });
    expect(env.OTEL_RESOURCE_ATTRIBUTES).toBe('cezar.task_id=t,cezar.workflow=my%20flow%20100%25,cezar.step=f%C3%A4x,cezar.branch=a%2Cb%3Dc');
  });

  it('keeps the operator\'s own attributes and drops an outer task\'s cezar.* ones', () => {
    const env = agentOtelContextEnv({ taskId: 'inner' }, {
      CEZ_AGENT_OTEL_CONTEXT: '1',
      OTEL_RESOURCE_ATTRIBUTES: 'deployment.environment=lab, cezar.task_id=outer,cezar.issue=1',
    });
    expect(env.OTEL_RESOURCE_ATTRIBUTES).toBe('deployment.environment=lab,cezar.task_id=inner');
  });

  it('labels a manager\'s own agent, which has no task, by manager, goal, job and turn', () => {
    const env = agentOtelContextEnv({ managerId: 'm1', goalId: 'g2', jobId: 'j3', turn: 'job' }, { CEZ_AGENT_OTEL_CONTEXT: '1' });
    expect(env.OTEL_RESOURCE_ATTRIBUTES).toBe('cezar.manager_id=m1,cezar.goal_id=g2,cezar.job_id=j3,cezar.turn=job');
  });

  it('never splits a character at the cap and never throws on a broken one', () => {
    const on = { CEZ_AGENT_OTEL_CONTEXT: '1' };
    const long = agentOtelContextEnv({ branch: `${'b'.repeat(199)}😀tail` }, on).OTEL_RESOURCE_ATTRIBUTES!;
    expect(long).toBe(`cezar.branch=${'b'.repeat(199)}${encodeURIComponent('😀')}`);
    expect(agentOtelContextEnv({ branch: 'x\ud800y' }, on).OTEL_RESOURCE_ATTRIBUTES).toBe('cezar.branch=x%EF%BF%BDy');
  });

  it('bounds the encoded value and drops malformed host entries', () => {
    const on = { CEZ_AGENT_OTEL_CONTEXT: '1', OTEL_RESOURCE_ATTRIBUTES: 'foo,team=a,=x' };
    const env = agentOtelContextEnv({ branch: '日'.repeat(200) }, on).OTEL_RESOURCE_ATTRIBUTES!;
    const [host, branch] = env.split(',');
    expect(host).toBe('team=a');
    expect(branch!.length - 'cezar.branch='.length).toBeLessThanOrEqual(400);
    expect(decodeURIComponent(branch!.slice('cezar.branch='.length))).toBe('日'.repeat(44));
  });

  it('merges an attribute value the launch already sets (an account env) instead of overwriting it', () => {
    const env = agentOtelContextEnv(
      { taskId: 'r1' },
      { CEZ_AGENT_OTEL_CONTEXT: '1', OTEL_RESOURCE_ATTRIBUTES: 'deployment.environment=dev,team=a' },
      'deployment.environment=prod,cezar.task_id=outer',
    );
    expect(env.OTEL_RESOURCE_ATTRIBUTES).toBe('team=a,deployment.environment=prod,cezar.task_id=r1');
  });

  it('omits absent or invalid numbers and caps long text', () => {
    const env = agentOtelContextEnv({ taskId: 'x'.repeat(500), issue: 0, pr: -2 }, { CEZ_AGENT_OTEL_CONTEXT: '1' });
    expect(env.OTEL_RESOURCE_ATTRIBUTES).toBe(`cezar.task_id=${'x'.repeat(200)}`);
  });
});
