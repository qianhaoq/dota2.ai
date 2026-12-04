/**
 * `dota2ai prepare <matchId> --dem <path> [--out <traceDir>] [--extract <bin>] [--lang en|zh|ru|es] [--json]`
 *
 * Parse a local Dota 2 `.dem` / `.dem.bz2` / `.dem.zst` replay file into a verified
 * `<matchId>.trace.json.gz` using `parseLocalDemFile`.
 *
 * Exit codes:
 *   0 ok
 *   2 invalid input / wrong_match / invalid_replay / too_large
 *   3 file not found / extractor not configured / repo modules unavailable
 *   4 extract or store failure
 */
import { resolve } from 'node:path';
import { normalizeMatchId } from '@dota2ai/review-engine';
import { parseFlags } from './agent.js';
import { EXIT, apiError } from './coachApi.js';

export const PREPARE_USAGE = 'Usage: dota2ai prepare <matchId> --dem <path> [--out <traceDir>] [--extract <bin>] [--lang en|zh|ru|es] [--json]';

const INPUT_REASONS = new Set(['no_match', 'wrong_match', 'invalid_replay', 'too_large']);
const NOT_FOUND_REASONS = new Set(['file_not_found', 'no_extractor']);

function messageForReason(reason, lang, matchId) {
  const zh = lang === 'zh';
  const ru = lang === 'ru';
  const es = lang === 'es';
  switch (reason) {
    case 'file_not_found':
      return zh ? '找不到指定的 .dem 录像文件。' : ru ? 'Указанный .dem файл не найден.' : es ? 'No se encontró el archivo de repetición .dem.' : 'Replay .dem file not found.';
    case 'invalid_replay':
      return zh ? '文件不是有效的 Dota 2 录像（需要 PBDEMS2 / bzip2 / zstd 格式且 >= 1 KB）。' : ru ? 'Файл не является корректным реплеем Dota 2 (ожидается PBDEMS2 / bzip2 / zstd, >= 1 КБ).' : es ? 'No es un archivo de repetición válido de Dota 2 (se espera PBDEMS2, bzip2 o zstd, >= 1 KB).' : 'Not a valid Dota 2 replay file (expected PBDEMS2, bzip2, or zstd, >= 1 KB).';
    case 'too_large':
      return zh ? '录像文件超过大小限制。' : ru ? 'Файл реплея превышает допустимый размер.' : es ? 'El archivo de repetición supera el tamaño máximo permitido.' : 'Replay file exceeds maximum allowed size.';
    case 'wrong_match':
      return zh ? `该录像文件不属于比赛 ${matchId}（match_id 不一致）。` : ru ? `Этот реплей не принадлежит матчу ${matchId} (несовпадение match_id).` : es ? `El archivo de repetición no pertenece a la partida ${matchId} (match_id no coincide).` : `Replay file does not belong to match ${matchId} (match_id mismatch).`;
    case 'no_extractor':
      return zh ? '缺少 dota-extract 可执行文件：请传 --extract <路径> 或设置 DOTA_EXTRACT_BIN。' : ru ? 'Не указан бинарник dota-extract: передайте --extract <путь> или задайте DOTA_EXTRACT_BIN.' : es ? 'Falta el binario dota-extract: pasa --extract <bin> o define DOTA_EXTRACT_BIN.' : 'Missing dota-extract binary: pass --extract <bin> or set DOTA_EXTRACT_BIN.';
    default:
      return zh ? `本地录像解析失败（${reason ?? 'error'}）。` : ru ? `Не удалось разобрать локальный реплей (${reason ?? 'error'}).` : es ? `Error al procesar la repetición local (${reason ?? 'error'}).` : `Failed to parse local replay (${reason ?? 'error'}).`;
  }
}

export function parsePrepareArgs(argv, env = process.env) {
  const { pos, flags } = parseFlags(argv, { values: ['--dem', '--out', '--extract', '--lang'] });
  const rawMatch = pos[0];
  const matchId = normalizeMatchId(rawMatch);
  if (!matchId || !flags.dem) throw apiError('INVALID_INPUT', PREPARE_USAGE);
  const lang = flags.lang ?? 'en';
  const outDir = resolve(flags.out || env?.AGENT_TRACE_DIR || process.cwd());
  const extractorBin = String(flags.extract || env?.DOTA_EXTRACT_BIN || '').trim();
  return {
    matchId,
    demPath: resolve(flags.dem),
    outDir,
    extractorBin,
    lang,
    json: Boolean(flags.json),
  };
}

async function loadPipelineDeps() {
  try {
    const [pipeMod, storeMod] = await Promise.all([
      import('../../../lib/agent/tracePipeline.js'),
      import('../../../lib/agent/stores.js'),
    ]);
    return {
      parseLocalDemFileImpl: pipeMod.parseLocalDemFile,
      createTraceStoreImpl: (dir) => storeMod.createTraceStore(storeMod.createFileStore(dir)),
    };
  } catch {
    return null;
  }
}

/**
 * @param {string[]} args
 * @param {{
 *   stdout?: { write: (s: string) => any },
 *   stderr?: { write: (s: string) => any },
 *   env?: NodeJS.ProcessEnv,
 *   parseLocalDemFileImpl?: Function,
 *   createTraceStoreImpl?: Function,
 *   archive?: any,
 * }} [options]
 */
export async function runPrepare(args, {
  stdout = process.stdout,
  stderr = process.stderr,
  env = process.env,
  parseLocalDemFileImpl = undefined,
  createTraceStoreImpl = undefined,
  archive = null,
} = {}) {
  let opts;
  try {
    opts = parsePrepareArgs(args.slice(1), env);
  } catch (e) {
    stderr.write(`${e.message}\n`);
    return EXIT[e.code] ?? 2;
  }

  let parseFn = parseLocalDemFileImpl;
  let makeStore = createTraceStoreImpl;
  if (!parseFn || !makeStore) {
    const loaded = await loadPipelineDeps();
    if (!loaded) {
      const msg = 'dota2ai prepare requires a checkout of the dota2.ai repository (lib/agent/tracePipeline.js not bundled in standalone tarball).';
      if (opts.json) stdout.write(`${JSON.stringify({ ok: false, reason: 'unavailable', error: msg })}\n`);
      else stderr.write(`${msg}\n`);
      return 3;
    }
    parseFn ??= loaded.parseLocalDemFileImpl;
    makeStore ??= loaded.createTraceStoreImpl;
  }

  let res;
  try {
    const store = makeStore(opts.outDir);
    res = await parseFn({
      matchId: opts.matchId,
      demPath: opts.demPath,
      extractorBin: opts.extractorBin,
      store,
      archive,
    });
  } catch {
    const msg = messageForReason('extract_failed', opts.lang, opts.matchId);
    if (opts.json) stdout.write(`${JSON.stringify({ ok: false, match_id: Number(opts.matchId), reason: 'extract_failed', error: msg })}\n`);
    else stderr.write(`${msg}\n`);
    return 4;
  }

  if (!res?.ok) {
    const reason = res?.reason ?? 'extract_failed';
    const msg = messageForReason(reason, opts.lang, opts.matchId);
    if (opts.json) stdout.write(`${JSON.stringify({ ok: false, match_id: Number(opts.matchId), reason, error: msg })}\n`);
    else stderr.write(`${msg}\n`);
    if (INPUT_REASONS.has(reason)) return 2;
    if (NOT_FOUND_REASONS.has(reason)) return 3;
    return 4;
  }

  const tracePath = resolve(opts.outDir, `${opts.matchId}.trace.json.gz`);
  const payload = {
    ok: true,
    match_id: Number(opts.matchId),
    trace_path: tracePath,
    bytes: res.bytes ?? null,
    demo_bytes: res.demo_bytes ?? null,
    format: res.format ?? null,
    ms: res.ms ?? null,
  };
  if (opts.json) {
    stdout.write(`${JSON.stringify(payload)}\n`);
  } else {
    const zh = opts.lang === 'zh';
    const ru = opts.lang === 'ru';
    const es = opts.lang === 'es';
    stdout.write(
      zh
        ? `已生成轨迹：${tracePath}（${res.bytes ?? 0} 字节，耗时 ${res.ms ?? 0} ms）\n查询示例：dota2ai trace match_overview --trace ${tracePath}\n`
        : ru
          ? `Трасса готова: ${tracePath} (${res.bytes ?? 0} Б, ${res.ms ?? 0} мс)\nПример запроса: dota2ai trace match_overview --trace ${tracePath}\n`
          : es
            ? `Traza lista: ${tracePath} (${res.bytes ?? 0} bytes, ${res.ms ?? 0} ms)\nConsúltala con: dota2ai trace match_overview --trace ${tracePath}\n`
            : `Trace ready: ${tracePath} (${res.bytes ?? 0} bytes, ${res.ms ?? 0} ms)\nQuery it with: dota2ai trace match_overview --trace ${tracePath}\n`,
    );
  }
  return 0;
}
