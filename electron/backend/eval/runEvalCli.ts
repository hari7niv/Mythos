import fs from 'fs';
import os from 'os';
import path from 'path';
import type { ProviderType } from '../../../src/types/studio';
import {
  ModelsConfigStore,
  createProviderInstance,
} from '../providers';
import { formatEvalReportTable, runEvaluationHarness } from './runner';

function parseCliArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const val = argv[i + 1];
    if (val && !val.startsWith('--')) {
      out[key] = val;
      i += 1;
    } else {
      out[key] = 'true';
    }
  }
  return out;
}

function findConfiguredUserDataDir(): string | null {
  const candidates = [
    process.env.APPDATA ? path.join(process.env.APPDATA, 'mythos') : null,
    path.join(os.homedir(), 'Library', 'Application Support', 'mythos'),
    path.join(os.homedir(), '.config', 'mythos'),
    path.join(process.cwd(), '.mythos-userdata'),
  ].filter(Boolean) as string[];

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'mythos-models.json'))) {
      return dir;
    }
  }
  return null;
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const outPath =
    args.out || path.resolve(process.cwd(), 'eval-report.json');

  const envUrl = args['base-url'] || process.env.MYTHOS_EVAL_URL;
  const envModel = args.model || process.env.MYTHOS_EVAL_MODEL;
  const envType =
    (args.type as ProviderType | undefined) ||
    (process.env.MYTHOS_EVAL_TYPE as ProviderType | undefined) ||
    'ollama';
  const envApiKey = args['api-key'] || process.env.MYTHOS_EVAL_API_KEY || null;

  let extractionProvider;
  let extractionModel = envModel || '';
  let verificationProvider;
  let verificationModel = envModel || '';
  let extractionRoleConfig;

  if (envUrl && envModel) {
    extractionProvider = createProviderInstance(
      {
        id: 'eval-cli',
        name: `CLI (${envType})`,
        type: envType,
        baseUrl: envUrl,
        enabled: true,
      },
      envApiKey,
      false
    );
    verificationProvider = extractionProvider;
  } else {
    const userDataDir = args['user-data'] || findConfiguredUserDataDir();
    if (!userDataDir) {
      console.error(
        [
          'No configured Mythos provider found for eval.',
          'Either configure an Extraction model inside Mythos first, or pass CLI flags:',
          '  npm run eval -- --type ollama --base-url http://127.0.0.1:11434 --model llama3.1:8b',
        ].join('\n')
      );
      process.exitCode = 1;
      return;
    }

    const store = new ModelsConfigStore(userDataDir);
    const cfg = store.readConfig();
    const extRole = cfg.roles.extraction;
    const extProvCfg = cfg.providers.find(
      (p) => p.id === extRole.providerId && p.enabled
    );
    if (!extProvCfg || !extRole.model?.trim()) {
      console.error(
        'Extraction role has no active provider/model assigned in mythos-models.json.'
      );
      process.exitCode = 1;
      return;
    }
    extractionProvider = createProviderInstance(
      extProvCfg,
      envApiKey,
      cfg.localOnly,
      { trustedLanHosts: cfg.trustedLanHosts }
    );
    extractionModel = extRole.model;
    extractionRoleConfig = extRole;

    const verRole = cfg.roles.verification;
    const verProvCfg = cfg.providers.find(
      (p) => p.id === verRole.providerId && p.enabled
    );
    if (verProvCfg && verRole.model?.trim()) {
      verificationProvider = createProviderInstance(
        verProvCfg,
        envApiKey,
        cfg.localOnly,
        { trustedLanHosts: cfg.trustedLanHosts }
      );
      verificationModel = verRole.model;
    } else {
      verificationProvider = extractionProvider;
      verificationModel = extractionModel;
    }
  }

  const report = await runEvaluationHarness({
    extractionProvider,
    extractionModel,
    verificationProvider,
    verificationModel,
    extractionRoleConfig,
    outPath,
  });

  console.log(formatEvalReportTable(report));
  console.log(`\nSaved JSON report to: ${outPath}`);
}

void main().catch((err) => {
  console.error('Evaluation failed:', err);
  process.exitCode = 1;
});
