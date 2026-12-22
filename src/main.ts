import { createChannel } from './channel.ts';
import { buildConfig } from './config.ts';
import { collectWireSummary } from './wire.ts';
import { buildGitStatus } from './git.ts';
import { parseKimiQuota } from './quota.ts';
import { renderLine } from './render.ts';
import { setAmbiguousWide } from './width.ts';

async function main(): Promise<void> {
  const channel = createChannel();
  const init = await channel.init;
  const config = buildConfig(init.hudConfig || {}, init.env || {});
  setAmbiguousWide(config.language === 'zh');

  const now = Date.now();
  const stdin = init.stdin || {};
  const wantGit = config.elementOrder.includes('project');
  const wantQuota = config.elementOrder.includes('quota');

  const probes: string[] = [];
  if (wantGit) probes.push('git.status');
  if (wantGit && config.gitShowLineDiff) probes.push('git.numstat');
  if (wantQuota) probes.push('kimi.quota');

  const answers = probes.length ? await channel.ask(probes) : {};

  const wire = init.demoWire
    ? init.demoWire
    : collectWireSummary(init.paths.agentsDir, init.paths.dataDir, init.paths.sessionDir || stdin.sessionId || 'default', now);
  const demoGit = init.demoGit;
  const git = wantGit
    ? buildGitStatus(
        demoGit ? { stdout: demoGit.status ?? '' } : answers['git.status'],
        demoGit ? { numstat: demoGit.numstat ?? '' } : answers['git.numstat'],
        stdin.gitBranch ?? null,
      )
    : null;

  const quotaProbe = init.demoQuota !== undefined ? init.demoQuota : answers['kimi.quota'];
  const quota = wantQuota ? parseKimiQuota(quotaProbe, now) : null;

  const columns = (() => {
    const raw = Number.parseInt(init.env?.COLUMNS || '', 10);
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  })();

  const line = renderLine({
    config,
    stdin,
    modelConfig: init.modelConfig || { models: {}, providers: {} },
    wire,
    git,
    quota,
    now,
    columns,
  });

  channel.replyLine(line);
  process.exit(0);
}

main().catch(() => {
  try { process.exit(1); } catch {}
});
