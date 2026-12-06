#!/usr/bin/env node
// The heavy-run shims' entry (spec 2026-12-04-machine-resource-caps): takes a slot and runs the
// command without booting index.ts's whole module graph for every `npm test`.
import { runHeavyCommand } from './core/heavy-shims.ts';

process.exitCode = await runHeavyCommand(process.argv.slice(2), { reraise: true });
