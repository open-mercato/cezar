import { refreshSkillRepoInputSchema, type ImportableSkill } from '@open-mercato/cezar-contract';
import { Hono } from 'hono';
import { z } from 'zod';
import { gatedSkillsRepos } from '../config.ts';
import { getTeamSkillsCached, listSkillRepos, refreshSkillRepo, refreshTeamSkills, waitForTeamSkills } from '../skills-remote.ts';
import { discoverSkills } from '../skills.ts';
import type { ProjectContext } from './project-context.ts';
import { jsonZodValidator, queryZodValidator } from './validators.ts';

type ProjectApiEnv = { Variables: { project: ProjectContext } };

/** A repeated query key collapses to its first value (`queryValue` in server.ts). */
const waitQuery = z.object({
  wait: z.union([z.string(), z.array(z.string()).transform((v) => v[0] as string)]).optional(),
});

/** The skills family (project-scoped). `createApp` mounts it beside `v1`, because inlining it
 *  there pushes `createAppParts` past the compiler's size limit (TS7056). */
export const skillsRoutes = new Hono<ProjectApiEnv>()
  .get('/skills', queryZodValidator(waitQuery), async (c) => {
    const repoRoot = c.get('project').root;
    // The default read stays fast and starts the team load in the background.
    // The cockpit follows it with `wait=1`, off the render path, so a cold
    // cache converges without polling or a manual reload (spec 005 / #555).
    if (c.req.valid('query').wait === '1') await waitForTeamSkills(repoRoot);
    return c.json(await discoverSkills(repoRoot));
  })

  // Every skill the team repos offer, regardless of enabled state, so the Skills catalog can
  // list and preview disabled entries. `added` marks the ones from repositories the user added.
  // `wait=1` waits out a cold team-skill cache, same as `GET /skills` (spec 005).
  .get('/skills/importable', queryZodValidator(waitQuery), async (c) => {
    const repoRoot = c.get('project').root;
    const gated = await gatedSkillsRepos(repoRoot);
    if (c.req.valid('query').wait === '1') await waitForTeamSkills(repoRoot);
    const importable: ImportableSkill[] = getTeamSkillsCached(repoRoot).map((skill) =>
      skill.team && gated.has(skill.team.repo) ? skill : { ...skill, added: true },
    );
    return c.json(importable);
  })

  // Refresh team skills (spec 005): clone/fetch the configured skills repos,
  // then return the merged catalog. Degrades quietly — offline just means the
  // team entries stay as they were (or absent).
  .post('/skills/refresh', async (c) => {
    const { root: repoRoot } = c.get('project');
    await refreshTeamSkills(repoRoot);
    return c.json(await discoverSkills(repoRoot));
  })

  // Which commit of each skills repo is in use, from the local clones. `wait=1` as above.
  .get('/skills/repos', queryZodValidator(waitQuery), async (c) => {
    const repoRoot = c.get('project').root;
    if (c.req.valid('query').wait === '1') await waitForTeamSkills(repoRoot);
    return c.json(await listSkillRepos(repoRoot));
  })

  // Refresh one of them. The body only selects a configured source, it never names a new remote.
  .post('/skills/repos/refresh', jsonZodValidator(refreshSkillRepoInputSchema), async (c) => {
    const { repo, ref } = c.req.valid('json');
    const status = await refreshSkillRepo(c.get('project').root, repo, ref);
    return status ? c.json(status) : c.json({ error: 'This skill repository is not configured.' }, 404);
  });
