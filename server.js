// MUST stay the first import: wraps console.* with secret redaction before any
// dependency (openai SDK, express, …) can log raw provider output to stdout.
import './lib/installConsoleRedaction.js';
import { attachMcp } from '@dota2ai/mcp';
import { securityHeaders } from './lib/securityHeaders.js';
import { LLMS_TXT } from './lib/llmsTxt.js';
import { asyncHandler, internalErrorHandler } from './lib/asyncHandler.js';

import express from 'express';
import path from 'path';
import fs from 'fs';

import { fileURLToPath } from 'url';
import OpenAI from 'openai';

import { validateReviewPostRequest } from './lib/matchReview/reviewRequestGuard.js';

import {
  createParseRequestTracker,
  createParseRequestBudget,
} from './lib/matchReview/matchParse.js';
import { createMatchDetailCache } from './lib/matchReview/matchDetailCache.js';
import { isMatchParsed } from './lib/matchReview/matchParse.js';
import { createGcsBucket } from './lib/matchReview/replayIngest/gcs.js';
import { createMatchStore } from './lib/matchStore.js';
import { createReviewParseRequestHandler, rejectParseRequestGet } from './lib/matchReview/parseRequestEndpoint.js';
import { isRetryableHttpStatus, mapOpenDotaFetchError } from './lib/matchReview/openDotaErrors.js';

import { computeApiHealth } from './lib/serverHealth.js';
import { combineAbortSignals } from './lib/abortSignals.js';

import { redactSecrets } from './lib/llmErrors.js';
import { publicModelName, resolveDeepSeekConfig, loggableModelName } from './lib/llmConfig.js';
import { jsonBodyErrorHandler } from './lib/jsonBodyErrors.js';
import { matchPathRedirect, retiredPathRedirect } from './lib/matchPathRedirect.js';
import { staticNotFound } from './lib/staticNotFound.js';
import { parsePositiveInt } from './lib/positiveInt.js';

import {
  createParseRequestSubmitter,
  PARSE_REQUEST_TIMEOUT_MS,
} from './lib/matchReview/parseRequestSubmit.js';
import { parseTrustedProxyHops, resolveClientIp as resolveClientIpFromParts } from './lib/clientIp.js';

import { validateAnalyticsEvent, createAnalyticsRateLimiter } from './lib/analyticsEvents.js';
import { createSlidingWindowLimiter } from './lib/rateLimiter.js';
import { heroInfo } from './lib/agent/scoreboard.js';
import { replayReview } from './lib/agent/replayTool.js';
import { createAgentRouter } from './lib/agent/router.js';
import { createByokConcurrencyGuard, createByokFactory } from './lib/agent/byok.js';
import { createSharedCallerDailyCap, createSharedDailyCap } from './lib/agent/sharedDailyCap.js';
import { createSlots } from './lib/agent/slots.js';
import { createAgentService, SLOW_REVIEW_MAX_MS } from './lib/agent/service.js';
import { resolveChatManifestSecret } from './lib/agent/chatManifest.js';
import { createArchiveScheduler, DEFAULT_PREARCHIVE_DAILY_MAX } from './lib/agent/archiveScheduler.js';
import { createBalanceMonitor } from './lib/agent/modelBalance.js';
import { warmShowcase } from './lib/agent/showcase.js';
import { createPatchRouter } from './lib/patch/router.js';
import { createPatchNews } from './lib/patch/news.js';
import { createSiteFeedbackRouter } from './lib/siteFeedback.js';
import { createChatLogger } from './lib/chatLog.js';
import { createLiveNotes } from './lib/patch/liveNotes.js';
import { createValveFetch } from './lib/patch/valveFetch.js';
import { createTaskAuth, createTaskDispatcher } from './lib/agent/tasks.js';
import { createBucketStore, createFileStore, createJsonStore, createTraceStore } from './lib/agent/stores.js';
import { createReplayArchiveFromEnv } from './lib/agent/replayArchive.js';
import { createRemotePipeline, createTracePipeline } from './lib/agent/tracePipeline.js';
import { createReplaySource } from './lib/agent/replaySource.js';
import { agentModels, primaryProviders } from './lib/agent/providers.js';
import { buildAgentEngines } from './lib/agent/engines.js';
import { DEFAULT_OUT_OF_CREDIT_REST_MS } from './lib/agent/failover.js';
import { createRecentService } from './lib/agent/recent.js';
import { createPlayerProfileService } from './lib/agent/playerProfile.js';
import { createLlmRateLimit, withDailyCap } from './lib/llmRateLimit.js';
import { rateLimitKey } from './lib/rateLimitKey.js';
import { createOpenDotaClient, OPENDOTA_BASE } from './lib/upstream/opendota.js';
import { createSharedCooldown } from './lib/upstream/sharedCooldown.js';
import { createStratzClient } from './lib/upstream/stratz.js';
import { parseUpstreamPrimary, sourceOrder, fetchFromSources } from './lib/upstream/sourceOrder.js';
import { createSteamGcClient } from './lib/upstream/steamGc.js';
import { createSteamWebApiClient } from './lib/upstream/steamWebApi.js';
import { createIdTokenProvider, createOdotaParserClient } from './lib/upstream/odotaParser.js';
import { chooseParseSubmitter, createSelfHostedParseSubmitter } from './lib/matchReview/selfHostedParse.js';
import { loadConstantsSnapshot } from './lib/constantsSnapshot.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.disable('x-powered-by');
const PORT = process.env.PORT || 8080;
const HOST = process.env.HOST || '0.0.0.0';

app.use(securityHeaders);
app.use(express.json());
// Malformed/oversized JSON bodies get a JSON error here (Express's default is
// an HTML "Bad Request" page). Registered as an error handler right after the
// body parser; anything else passes through to the default handling untouched.
app.use(jsonBodyErrorHandler);

// www → apex: works when www.dota2.ai points at this Cloud Run service.
// Use 308 (not 301) so POST/SSE keep their method when Fetch follows the redirect.
// If DNS/CDN still serves a different origin for www, configure redirect there as follow-up.
app.use((req, res, next) => {
  const host = (req.hostname || '').toLowerCase();
  if (host === 'www.dota2.ai') {
    return res.redirect(308, `https://dota2.ai${req.originalUrl || '/'}`);
  }
  next();
});

const apiKey = process.env.DEEPSEEK_API_KEY;
if (!apiKey) {
  console.warn("WARNING: DEEPSEEK_API_KEY is not set in the server environment.");
}

const steamApiKey = process.env.STEAM_WEB_API_KEY;
if (steamApiKey) {
  console.log("INFO: STEAM_WEB_API_KEY is configured, localized hero names will be available.");
} else {
  console.log("INFO: STEAM_WEB_API_KEY not set, using OpenDota constants only (graceful fallback).");
}

// DeepSeek model + thinking mode (lib/llmConfig.js): env-tunable, defaults to
// deepseek-flash with thinking disabled — review cards and follow-ups answer
// inside a 40s deadline and thinking mode would blow through it.
const deepseekConfig = resolveDeepSeekConfig(process.env);
const DEEPSEEK_MODEL = deepseekConfig.model;
// Merged into every DeepSeek chat.completions.create body (thinking toggle);
const deepseekExtraBody = deepseekConfig.extraBody;
// Never log the raw model value: a key/secret pasted into DEEPSEEK_MODEL must
// not reach the logs — loggableModelName whitelists/masks it.
console.log(`INFO: DeepSeek model=${loggableModelName(deepseekConfig.model)} thinking=${deepseekConfig.thinking}`);
if (deepseekConfig.legacyMappedFrom) {
  console.warn(`WARNING: DEEPSEEK_MODEL=${loggableModelName(deepseekConfig.legacyMappedFrom)} is a retired DeepSeek model name; using ${loggableModelName(deepseekConfig.model)} instead.`);
}
if (deepseekConfig.credentialMappedFrom) {
  // Value withheld on purpose: it looks like an API key/credential.
  console.warn('WARNING: DEEPSEEK_MODEL looks like an API key/credential; ignoring it and using the default model instead.');
}

// ============ External API URLs ============
const OPENDOTA_API = OPENDOTA_BASE;

 // 1 hour for matchup data
const CONSTANTS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;   

// OpenDota constants shipped with the build (scripts/refresh-data.mjs): no
// constants requests at runtime. Without a snapshot the getters fetch, as before.
const CONSTANTS = loadConstantsSnapshot();

// ============ Cache Storage ============
const cache = {
  heroStats: { data: null, timestamp: 0 },
  matchups: new Map(), // Map<heroId, { data, timestamp }>
  itemPopularity: new Map(), // Map<heroId, { data, timestamp }>
  // Foundation data constants
  heroes: { data: null, timestamp: 0 },
  items: { data: null, timestamp: 0 },
  abilities: { data: null, timestamp: 0 },
  // Steam localized data
  steamHeroesZh: { data: null, timestamp: 0 },
  steamHeroesEn: { data: null, timestamp: 0 },
  // Pro/Public matches
  proMatches: { data: null, timestamp: 0 },
  publicMatches: { data: null, timestamp: 0 },
  publicMatchesHighMmr: { data: null, timestamp: 0 },
  reviewSuggestions: { data: {} },
};

function redactFetchUrl(url) {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return String(url).split('?')[0];
  }
}

function enrichUpstreamError(err, url, status) {
  const message = status != null ? `HTTP ${status}` : (err?.message || 'Fetch failed');
  const error = (err instanceof Error && status == null) ? err : new Error(message);
  if (status != null) error.status = status;
  else if (err?.status != null) error.status = err.status;

  const resolvedStatus = error.status;
  if (resolvedStatus != null) {
    error.retryable = isRetryableHttpStatus(resolvedStatus);
  } else {
    // network / timeout — retryable unless caller aborted
    error.retryable = err?.name !== 'AbortError';
  }

  if (typeof url === 'string' && url.includes('api.opendota.com')) {
    error.upstream = 'opendota';
  } else if (err?.upstream) {
    error.upstream = err.upstream;
  }
  return error;
}

// Every OpenDota request goes through one client: API key, token bucket,
// in-flight merging, Retry-After and a 429 cooldown (lib/upstream/opendota.js).
// One GCS bucket (MATCH_CACHE_BUCKET) backs both the durable match cache and
// the OpenDota cooldown that every instance shares. Unset: memory only.
const cacheBucket = (() => {
  const name = (process.env.MATCH_CACHE_BUCKET || '').trim();
  if (!name) return null;
  try { return createGcsBucket(name); } catch (err) {
    console.warn(`[match-store] disabled: ${err?.message || err}`);
    return null;
  }
})();
const opendotaCooldown = cacheBucket
  ? createSharedCooldown({ bucket: cacheBucket, log: (msg) => console.warn(`[opendota-cooldown] ${msg}`) })
  : undefined;
const opendota = createOpenDotaClient({
  apiKey: process.env.OPENDOTA_API_KEY || '',
  rpm: parsePositiveInt(process.env.OPENDOTA_RPM, 0, { max: 100000 }) || undefined,
  cooldown: opendotaCooldown,
  log: (msg) => console.warn(`[opendota] ${msg}`),
});

async function fetchWithRetry(url, retries = 2, delay = 500, options = {}) {
  const { timeoutMs, signal: callerSignal, priority, ...fetchOptions } = options;
  if (opendota.isOpenDota(url)) {
    return opendota.getJson(url, { retries, delay, timeoutMs, signal: callerSignal, priority });
  }
  const safeUrl = redactFetchUrl(url);

  for (let i = 0; i <= retries; i++) {
    const started = Date.now();
    try {
      const timeoutSignal = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
      const signal = combineAbortSignals([callerSignal, timeoutSignal]);
      const res = await fetch(url, { ...fetchOptions, ...(signal ? { signal } : {}) });
      const latencyMs = Date.now() - started;
      if (!res.ok) {
        console.warn(
          `[fetchWithRetry] ${safeUrl} attempt=${i + 1}/${retries + 1} status=${res.status} latencyMs=${latencyMs}`
        );
        const httpErr = enrichUpstreamError(new Error(`HTTP ${res.status}`), url, res.status);
        if (!isRetryableHttpStatus(res.status) || i === retries) throw httpErr;
        await new Promise((r) => setTimeout(r, delay * (i + 1)));
        continue;
      }
      if (i > 0) {
        console.warn(
          `[fetchWithRetry] ${safeUrl} attempt=${i + 1}/${retries + 1} status=${res.status} latencyMs=${latencyMs} ok`
        );
      }
      return await res.json();
    } catch (err) {
      const latencyMs = Date.now() - started;
      if (callerSignal?.aborted) throw err;
      const enriched = enrichUpstreamError(err, url, err?.status);
      console.warn(
        `[fetchWithRetry] ${safeUrl} attempt=${i + 1}/${retries + 1} status=${enriched.status ?? 'network'} latencyMs=${latencyMs} error=${redactSecrets(enriched.message)}`
      );
      if (i === retries || enriched.retryable === false) throw enriched;
      await new Promise((r) => setTimeout(r, delay * (i + 1)));
    }
  }
}

// ============ Chinese Hero Names Mapping ============
const HERO_NAMES_CN = {
  1: { nameZh: '敌法师', aliases: ['敌法', 'AM', '蓝猫克星'] },
  2: { nameZh: '斧王', aliases: ['斧头', '斧子'] },
  3: { nameZh: '祸乱之源', aliases: ['祸乱', 'Bane'] },
  4: { nameZh: '血魔', aliases: ['血', 'BS'] },
  5: { nameZh: '水晶室女', aliases: ['冰女', 'CM', '水晶'] },
  6: { nameZh: '卓尔游侠', aliases: ['小黑', 'Drow'] },
  7: { nameZh: '撼地者', aliases: ['小牛', 'ES', '撼地神牛'] },
  8: { nameZh: '主宰', aliases: ['剑圣', 'Jugg'] },
  9: { nameZh: '米拉娜', aliases: ['白虎', 'Mirana', 'POTM'] },
  10: { nameZh: '变体精灵', aliases: ['水人', 'Morphling'] },
  11: { nameZh: '影魔', aliases: ['SF', '灵魂守卫'] },
  12: { nameZh: '幻影长矛手', aliases: ['猴子', 'PL'] },
  13: { nameZh: '帕克', aliases: ['精灵龙', 'Puck'] },
  14: { nameZh: '帕吉', aliases: ['屠夫', 'Pudge'] },
  15: { nameZh: '剃刀', aliases: ['电棍', 'Razor'] },
  16: { nameZh: '沙王', aliases: ['蝎子', 'SK'] },
  17: { nameZh: '风暴之灵', aliases: ['蓝猫', 'Storm'] },
  18: { nameZh: '斯温', aliases: ['流浪剑客', 'Sven'] },
  19: { nameZh: '小小', aliases: ['山岭巨人', 'Tiny'] },
  20: { nameZh: '复仇之魂', aliases: ['VS', '复仇'] },
  21: { nameZh: '风行者', aliases: ['风行', 'WR', '风女'] },
  22: { nameZh: '宙斯', aliases: ['Zeus', '雷神'] },
  23: { nameZh: '昆卡', aliases: ['船长', 'Kunkka'] },
  25: { nameZh: '莉娜', aliases: ['Lina', '火女'] },
  26: { nameZh: '莱恩', aliases: ['Lion', '狮子'] },
  27: { nameZh: '暗影萨满', aliases: ['萨满', 'SS', '小Y'] },
  28: { nameZh: '斯拉达', aliases: ['大鱼', 'Slardar'] },
  29: { nameZh: '潮汐猎人', aliases: ['潮汐', 'Tide'] },
  30: { nameZh: '巫医', aliases: ['WD', '医生'] },
  31: { nameZh: '巫妖', aliases: ['Lich', '冰巫妖'] },
  32: { nameZh: '力丸', aliases: ['隐刺', 'Riki'] },
  33: { nameZh: '谜团', aliases: ['Enigma', '黑洞'] },
  34: { nameZh: '修补匠', aliases: ['TK', 'Tinker'] },
  35: { nameZh: '狙击手', aliases: ['火枪', 'Sniper'] },
  36: { nameZh: '瘟疫法师', aliases: ['死灵法师', 'Necro'] },
  37: { nameZh: '术士', aliases: ['Warlock'] },
  38: { nameZh: '兽王', aliases: ['BM', 'Beastmaster'] },
  39: { nameZh: '痛苦女王', aliases: ['QOP', '女王'] },
  40: { nameZh: '剧毒术士', aliases: ['毒狗', 'Veno'] },
  41: { nameZh: '虚空假面', aliases: ['虚空', 'Void', 'FV'] },
  42: { nameZh: '冥魂大帝', aliases: ['骷髅王', 'WK'] },
  43: { nameZh: '死亡先知', aliases: ['DP', '死灵女巫'] },
  44: { nameZh: '幻影刺客', aliases: ['PA', '幻刺'] },
  45: { nameZh: '帕格纳', aliases: ['骨法', 'Pugna'] },
  46: { nameZh: '圣堂刺客', aliases: ['TA', '圣堂'] },
  47: { nameZh: '冥界亚龙', aliases: ['毒龙', 'Viper'] },
  48: { nameZh: '露娜', aliases: ['Luna', '月骑'] },
  49: { nameZh: '龙骑士', aliases: ['DK', 'Dragon Knight'] },
  50: { nameZh: '戴泽', aliases: ['暗牧', 'Dazzle'] },
  51: { nameZh: '发条技师', aliases: ['发条', 'Clock'] },
  52: { nameZh: '拉席克', aliases: ['老鹿', 'Leshrac'] },
  53: { nameZh: '先知', aliases: ['NP', "Nature's Prophet"] },
  54: { nameZh: '噬魂鬼', aliases: ['小狗', 'LS', 'Naix'] },
  55: { nameZh: '黑暗贤者', aliases: ['黑贤', 'DS'] },
  56: { nameZh: '克林克兹', aliases: ['小骷髅', 'Clinkz'] },
  57: { nameZh: '全能骑士', aliases: ['全能', 'Omni'] },
  58: { nameZh: '魅惑魔女', aliases: ['小鹿', 'Enchantress'] },
  59: { nameZh: '哈斯卡', aliases: ['神灵武士', 'Huskar'] },
  60: { nameZh: '暗夜魔王', aliases: ['夜魔', 'NS'] },
  61: { nameZh: '育母蜘蛛', aliases: ['蜘蛛', 'Brood'] },
  62: { nameZh: '赏金猎人', aliases: ['赏金', 'BH'] },
  63: { nameZh: '编织者', aliases: ['蚂蚁', 'Weaver'] },
  64: { nameZh: '杰奇洛', aliases: ['双头龙', 'Jakiro'] },
  65: { nameZh: '蝙蝠骑士', aliases: ['蝙蝠', 'Bat'] },
  66: { nameZh: '陈', aliases: ['Chen', '奶陈'] },
  67: { nameZh: '幽鬼', aliases: ['Spectre', '幽灵'] },
  68: { nameZh: '远古冰魄', aliases: ['冰魂', 'AA'] },
  69: { nameZh: '末日使者', aliases: ['末日', 'Doom'] },
  70: { nameZh: '熊战士', aliases: ['大熊', 'Ursa'] },
  71: { nameZh: '裂魂人', aliases: ['白牛', 'SB'] },
  72: { nameZh: '矮人直升机', aliases: ['飞机', 'Gyro'] },
  73: { nameZh: '炼金术士', aliases: ['炼金', 'Alch'] },
  74: { nameZh: '祈求者', aliases: ['卡尔', 'Invoker'] },
  75: { nameZh: '沉默术士', aliases: ['沉默', 'Silencer'] },
  76: { nameZh: '殁境神蚀者', aliases: ['OD', '黑鸟'] },
  77: { nameZh: '狼人', aliases: ['Lycan', '狼王'] },
  78: { nameZh: '酒仙', aliases: ['熊猫', 'Brew'] },
  79: { nameZh: '暗影恶魔', aliases: ['SD', '暗魔'] },
  80: { nameZh: '德鲁伊', aliases: ['熊德', 'LD'] },
  81: { nameZh: '混沌骑士', aliases: ['CK', '混沌'] },
  82: { nameZh: '米波', aliases: ['地卜师', 'Meepo'] },
  83: { nameZh: '树精卫士', aliases: ['大树', 'Treant'] },
  84: { nameZh: '食人魔魔法师', aliases: ['蓝胖', 'Ogre'] },
  85: { nameZh: '不朽尸王', aliases: ['尸王', 'Undying'] },
  86: { nameZh: '拉比克', aliases: ['Rubick', '法师'] },
  87: { nameZh: '干扰者', aliases: ['萨尔', 'Disruptor'] },
  88: { nameZh: '司夜刺客', aliases: ['小强', 'Nyx'] },
  89: { nameZh: '娜迦海妖', aliases: ['小娜迦', 'Naga'] },
  90: { nameZh: '光之守卫', aliases: ['KOTL', '光法'] },
  91: { nameZh: '艾欧', aliases: ['小精灵', 'Io'] },
  92: { nameZh: '维萨吉', aliases: ['死灵飞龙', 'Visage'] },
  93: { nameZh: '斯拉克', aliases: ['小鱼人', 'Slark'] },
  94: { nameZh: '美杜莎', aliases: ['大娜迦', 'Medusa'] },
  95: { nameZh: '巨魔战将', aliases: ['巨魔', 'Troll'] },
  96: { nameZh: '半人马战行者', aliases: ['人马', 'Centaur'] },
  97: { nameZh: '马格纳斯', aliases: ['猛犸', 'Magnus'] },
  98: { nameZh: '伐木机', aliases: ['伐木', 'Timber'] },
  99: { nameZh: '钢背兽', aliases: ['刚背', 'BB'] },
  100: { nameZh: '巨牙海民', aliases: ['海民', 'Tusk'] },
  101: { nameZh: '天怒法师', aliases: ['天怒', 'Sky'] },
  102: { nameZh: '亚巴顿', aliases: ['死骑', 'Abaddon'] },
  103: { nameZh: '上古巨神', aliases: ['大牛', 'ET'] },
  104: { nameZh: '军团指挥官', aliases: ['军团', 'LC'] },
  105: { nameZh: '工程师', aliases: ['炸弹人', 'Techies'] },
  106: { nameZh: '灰烬之灵', aliases: ['火猫', 'Ember'] },
  107: { nameZh: '大地之灵', aliases: ['土猫', 'Earth Spirit'] },
  108: { nameZh: '孽主', aliases: ['大根', 'Underlord'] },
  109: { nameZh: '恐怖利刃', aliases: ['TB', 'Terrorblade'] },
  110: { nameZh: '凤凰', aliases: ['火鸟', 'Phoenix'] },
  111: { nameZh: '神谕者', aliases: ['先知', 'Oracle'] },
  112: { nameZh: '寒冬飞龙', aliases: ['冰龙', 'WW'] },
  113: { nameZh: '天穹守望者', aliases: ['电狗', 'Arc'] },
  114: { nameZh: '齐天大圣', aliases: ['猴王', 'MK'] },
  119: { nameZh: '邪影芳灵', aliases: ['小仙女', 'Willow'] },
  120: { nameZh: '石鳞剑士', aliases: ['穿山甲', 'Pangolier'] },
  121: { nameZh: '天涯墨客', aliases: ['墨客', 'Grimstroke'] },
  123: { nameZh: '森海飞霞', aliases: ['松鼠', 'Hoodwink'] },
  126: { nameZh: '虚无之灵', aliases: ['紫猫', 'Void Spirit'] },
  128: { nameZh: '电炎绝手', aliases: ['奶奶', 'Snapfire'] },
  129: { nameZh: '玛尔斯', aliases: ['战神', 'Mars'] },
  131: { nameZh: '马戏团团长', aliases: ['团长', 'Ringmaster'] },
  135: { nameZh: '破晓辰星', aliases: ['破晓', 'Dawnbreaker'] },
  136: { nameZh: '玛西', aliases: ['Marci', '小丫头'] },
  137: { nameZh: '獸', aliases: ['原始', 'Primal'] },
  138: { nameZh: '穆尔塔', aliases: ['女枪', 'Muerta'] },
  145: { nameZh: '凯斯', aliases: ['Kez', '刺客'] },
  155: { nameZh: '拉戈', aliases: ['Largo'] },
};

// ============ OpenDota Constants Fetchers ============

async function getHeroConstants(fetchOptions = {}) {
  if (CONSTANTS.heroes) {
    if (!cache.heroes.data) cache.heroes = { data: CONSTANTS.heroes, timestamp: Date.now() };
    return CONSTANTS.heroes;
  }
  const now = Date.now();
  if (cache.heroes.data && (now - cache.heroes.timestamp) < CONSTANTS_CACHE_TTL_MS) {
    return cache.heroes.data;
  }
  try {
    const data = await fetchWithRetry(`${OPENDOTA_API}/constants/heroes`, 2, 500, fetchOptions);
    cache.heroes = { data, timestamp: now };
    console.log(`Loaded ${Object.keys(data).length} heroes from OpenDota constants`);
    return data;
  } catch (err) {
    console.error('Failed to fetch hero constants:', redactSecrets(err.message));
    return cache.heroes.data || {};
  }
}

async function getItemConstants(fetchOptions = {}) {
  if (CONSTANTS.items) {
    if (!cache.items.data) cache.items = { data: CONSTANTS.items, timestamp: Date.now() };
    return CONSTANTS.items;
  }
  const now = Date.now();
  if (cache.items.data && (now - cache.items.timestamp) < CONSTANTS_CACHE_TTL_MS) {
    return cache.items.data;
  }
  try {
    const data = await fetchWithRetry(`${OPENDOTA_API}/constants/items`, 2, 500, fetchOptions);
    cache.items = { data, timestamp: now };
    console.log(`Loaded ${Object.keys(data).length} items from OpenDota constants`);
    return data;
  } catch (err) {
    console.error('Failed to fetch item constants:', redactSecrets(err.message));
    return cache.items.data || {};
  }
}

async function getAbilityConstants(fetchOptions = {}) {
  if (CONSTANTS.abilities) {
    if (!cache.abilities.data) cache.abilities = { data: CONSTANTS.abilities, timestamp: Date.now() };
    return CONSTANTS.abilities;
  }
  const now = Date.now();
  if (cache.abilities.data && (now - cache.abilities.timestamp) < CONSTANTS_CACHE_TTL_MS) {
    return cache.abilities.data;
  }
  try {
    const data = await fetchWithRetry(`${OPENDOTA_API}/constants/abilities`, 2, 500, fetchOptions);
    cache.abilities = { data, timestamp: now };
    console.log(`Loaded ${Object.keys(data).length} abilities from OpenDota constants`);
    return data;
  } catch (err) {
    console.error('Failed to fetch ability constants:', redactSecrets(err.message));
    return cache.abilities.data || {};
  }
}

app.get('/health', (req, res) => {
  res.status(200).json({ 
    status: 'healthy',
    timestamp: new Date().toISOString(),
    version: process.env.npm_package_version || '1.0.0'
  });
});

// OpenDota usage on this instance: calls and errors per endpoint, 429s,
// merged requests, queue state, and the remaining quota OpenDota reports.
// Counts only — no keys, no URLs with query strings.
app.get('/api/health/upstream', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    opendota: opendota.snapshot(),
    cooldown: opendotaCooldown ? opendotaCooldown.snapshot() : { shared: false },
    matchStore: matchStore ? matchStore.snapshot() : { configured: false },
    stratz: stratz ? stratz.snapshot() : { configured: false },
    steamGc: steamGc ? steamGc.snapshot() : { configured: false },
    steamWebApi: steamWebApi ? steamWebApi.snapshot() : { configured: false },
    parser: odotaParser ? { ...odotaParser.snapshot(), usable: Boolean(steamGc) } : { configured: false },
    sources: { primary: upstreamPrimary.primary, match: matchSources(), recent: recentSources() },
  });
});

let getFailoverStatus = () => ({ configured: false, activeProvider: apiKey ? 'deepseek' : null });

app.get('/api/health', (req, res) => {
  const health = computeApiHealth({
    heroesLoaded: cache.heroes.data !== null,
    itemsLoaded: cache.items.data !== null,
    abilitiesLoaded: cache.abilities.data !== null,
  });
  const failover = getFailoverStatus();

  res.status(200).json({
    status: health.status,
    apiKeyConfigured: !!apiKey,
    // Whitelisted name only: a custom DEEPSEEK_MODEL (internal alias / gateway
    // name) must not leak to anonymous callers; provider stays 'deepseek'.
    model: publicModelName(DEEPSEEK_MODEL),
    provider: 'deepseek',
    activeProvider: failover.activeProvider ?? (apiKey ? 'deepseek' : null),
    failover,
    opendotaConstants: {
      ...health.opendotaConstants,
      herosCacheAge: cache.heroes.data !== null ? Math.round((Date.now() - cache.heroes.timestamp) / 1000) : null,
      itemsCacheAge: cache.items.data !== null ? Math.round((Date.now() - cache.items.timestamp) / 1000) : null
    },
    chineseNameMapping: {
      heroCount: Object.keys(HERO_NAMES_CN).length,
      source: 'curated'
    }
  });
});

// ============ Constants warm-load (non-blocking, with retry) ============
const WARM_CONSTANTS_MAX_ATTEMPTS = 5;
const WARM_CONSTANTS_RETRY_DELAY_MS = 30 * 1000;

function warmLoadOpenDotaConstants(attempt = 1) {
  const allLoaded = () => cache.heroes.data !== null
    && cache.items.data !== null
    && cache.abilities.data !== null;
  Promise.all([getHeroConstants(), getItemConstants(), getAbilityConstants()])
    .then(() => {
      if (allLoaded()) {
        console.log('[constants] warm-load complete (heroes/items/abilities)');
        return;
      }
      if (attempt >= WARM_CONSTANTS_MAX_ATTEMPTS) {
        console.warn(`[constants] warm-load incomplete after ${attempt} attempts; /api/health reports degraded until first use`);
        return;
      }
      console.warn(`[constants] warm-load attempt ${attempt} incomplete; retrying in ${WARM_CONSTANTS_RETRY_DELAY_MS / 1000}s`);
      setTimeout(() => warmLoadOpenDotaConstants(attempt + 1), WARM_CONSTANTS_RETRY_DELAY_MS);
    })
    .catch((err) => {
      if (attempt >= WARM_CONSTANTS_MAX_ATTEMPTS) {
        console.warn(`[constants] warm-load failed after ${attempt} attempts (${redactSecrets(err?.message) || 'unknown'}); /api/health reports degraded until first use`);
        return;
      }
      console.warn(`[constants] warm-load attempt ${attempt} failed (${redactSecrets(err?.message) || 'unknown'}); retrying in ${WARM_CONSTANTS_RETRY_DELAY_MS / 1000}s`);
      setTimeout(() => warmLoadOpenDotaConstants(attempt + 1), WARM_CONSTANTS_RETRY_DELAY_MS);
    });
}

// ============ LLM endpoint per-IP rate limits + global cost guard ============
// Sliding-window per-IP limits for every route that can trigger a DeepSeek /
// Gemini completion: /api/chat, /api/analyze, /api/playbook, POST
// /api/suggestions and POST /api/review/:matchId (the GET facts route stays
// unlimited). One limiter per endpoint group so a chatty chat user cannot
// starve review requests. Budget is consumed by an explicit acquire() INSIDE
// each handler, after validation and after every no-LLM short-circuit — so
// invalid (400/413) requests, cache hits and deterministic answers never
// consume quota, and junk traffic cannot exhaust the budget real users depend
// on (QA P1). IPv6 clients are keyed by their /64 prefix
// (lib/rateLimitKey.js): rotating addresses inside one block cannot multiply
// an attacker's budget. Over-limit clients get a 429 with Retry-After.
// The global per-group cap no longer answers 429. In its place a generous
// global COST GUARD (LLM_GLOBAL_GUARD_<GROUP>, default 600/min) trips only
// under sustained aggregate abuse; a tripped request skips the LLM call and
// serves the route's existing deterministic fallback instead of failing, and
// does not consume that client's per-IP quota (it never reached the LLM).
// Env-tunable (see .env.example), parsed with parsePositiveInt and clamped to
// sane ceilings so a typo cannot disable or explode a limit. In-memory like
// the feedback limiter: per-instance, reset on redeploy.
const LLM_RATE_MAX_WINDOW_MS = 60 * 60 * 1000;
const LLM_RATE_MAX_PER_IP = 1000;
const LLM_GLOBAL_GUARD_MAX = 100000;
const LLM_GLOBAL_GUARD_DEFAULT = 600;
const LLM_RATE_WINDOW_MS = Math.min(
  parsePositiveInt(process.env.LLM_RATE_WINDOW_MS, 60000), LLM_RATE_MAX_WINDOW_MS,
);

function createLlmGroupLimiter(perIpEnvName, guardEnvName, perIpDefault) {
  return createSlidingWindowLimiter({
    limit: Math.min(parsePositiveInt(process.env[perIpEnvName], perIpDefault), LLM_RATE_MAX_PER_IP),
    // No guard env → no global bucket at all (deterministic, LLM-free routes).
    globalLimit: guardEnvName
      ? Math.min(parsePositiveInt(process.env[guardEnvName], LLM_GLOBAL_GUARD_DEFAULT), LLM_GLOBAL_GUARD_MAX)
      : undefined,
    windowMs: LLM_RATE_WINDOW_MS,
  });
}

const reviewLlmLimit = createLlmRateLimit({
  limiter: createLlmGroupLimiter('LLM_RATE_REVIEW_PER_IP', 'LLM_GLOBAL_GUARD_REVIEW', 30),
  resolveClientIp,
  name: 'review',
});

// ============ Match Replay Review ============
// Unparsed entries live under a short TTL and never overwrite parsed data
// (see lib/matchReview/matchDetailCache.js).
// Parsed matches never change: with MATCH_CACHE_BUCKET set they are kept in
// GCS, shared by every instance and every deploy (lib/matchStore.js). Reads
// are bounded and any store failure is a miss, so OpenDota stays the source.
// STRATZ as a fallback source when OpenDota fails (STRATZ_API_TOKEN; off
// without it). Its copies are basic and unparsed: see lib/upstream/stratz.js.
const stratz = process.env.STRATZ_API_TOKEN
  ? createStratzClient({ token: process.env.STRATZ_API_TOKEN, log: (msg) => console.warn(`[stratz] ${msg}`) })
  : null;

// Self-hosted Steam GC retriever (services/steam-retriever): Valve's own
// scoreboard when OpenDota is down. Off unless both env vars are set; a bad
// value disables it with a warning (the secret is never logged).
const steamGc = (() => {
  const url = (process.env.STEAM_RETRIEVER_URL || '').trim();
  const secret = process.env.STEAM_RETRIEVER_SECRET || '';
  if (!url && !secret) return null;
  try {
    return createSteamGcClient({ baseUrl: url, secret, log: (msg) => console.warn(`[steam-gc] ${msg}`) });
  } catch (err) {
    console.warn(`[steam-gc] disabled: ${err?.message || err}`);
    return null;
  }
})();

// Our own odota/parser instance (docs/SELF_HOSTED_PARSER.md): parses a Valve
// replay when OpenDota cannot. Off unless ODOTA_PARSER_URL is set, and only
// useful with the Steam GC retriever (it supplies the replay address).
// ODOTA_PARSER_AUDIENCE: send a Google ID token for that audience (a private
// Cloud Run service).
const odotaParser = (() => {
  const url = (process.env.ODOTA_PARSER_URL || '').trim();
  if (!url) return null;
  try {
    const audience = (process.env.ODOTA_PARSER_AUDIENCE || '').trim();
    return createOdotaParserClient({
      baseUrl: url,
      authHeader: audience ? createIdTokenProvider({ audience }) : undefined,
      log: (msg) => console.warn(`[odota-parser] ${msg}`),
    });
  } catch (err) {
    console.warn(`[odota-parser] disabled: ${err?.message || err}`);
    return null;
  }
})();

const matchStore = cacheBucket
  ? createMatchStore({ bucket: cacheBucket, isParsed: isMatchParsed, log: (msg) => console.warn(`[match-store] ${msg}`) })
  : null;

// Source order for a match: UPSTREAM_PRIMARY (opendota | steam_gc), then the
// other configured sources. OpenDota down or rate-limited (not "no such match",
// not a caller abort) falls through; a basic copy beats an error page.
const upstreamPrimary = parseUpstreamPrimary(process.env.UPSTREAM_PRIMARY);
if (upstreamPrimary.invalid) console.warn(`[upstream] UPSTREAM_PRIMARY=${upstreamPrimary.invalid} is not opendota|steam_gc; using opendota`);
const matchSources = () => sourceOrder('match', { primary: upstreamPrimary.primary, configured: { opendota: true, steam_gc: Boolean(steamGc), stratz: Boolean(stratz) } });
// Recent matches when OpenDota cannot answer: the Steam Web API, with the key
// already used for hero names. A bare list (lib/upstream/steamWebApi.js).
const steamWebApi = steamApiKey
  ? createSteamWebApiClient({ key: steamApiKey, log: (msg) => console.warn(`[steam-web-api] ${msg}`) })
  : null;
const recentSources = () => sourceOrder('recent', { primary: upstreamPrimary.primary, configured: { opendota: true, steam_web_api: Boolean(steamWebApi) } });

// A stored match is final, with one exception: a copy we parsed ourselves has
// no percentiles. When OpenDota is the primary source and answering, its
// parsed copy is the fuller one; otherwise (or if it has none) ours stands.
const isSelfParsed = (match) => match?.data_source === 'steam_gc+odota_parser';
async function fullerStoredCopy(stored, matchId, options = {}) {
  if (!isSelfParsed(stored)) return stored;
  if (upstreamPrimary.primary !== 'opendota' || opendota.outageOpen()) return stored;
  try {
    const raw = await fetchWithRetry(`${OPENDOTA_API}/matches/${matchId}`, 1, 500, { ...options, timeoutMs: options.timeoutMs ?? 15000 });
    if (!isMatchParsed(raw)) return stored;
    const fuller = { ...raw, opendota_fetched_at: new Date().toISOString() };
    // Keep it: the next cold instance, or an outage, should find OpenDota's copy.
    matchStore.replaceMatch(matchId, fuller, isSelfParsed);
    return fuller;
  } catch (err) {
    if (options.signal?.aborted) throw err;
    return stored;
  }
}

const matchDetailCache = createMatchDetailCache({
  fetchMatch: async (matchId, options = {}) => {
    const stored = matchStore ? await matchStore.getMatch(matchId) : null;
    if (stored) return fullerStoredCopy(stored, matchId, options);
    const { value } = await fetchFromSources(matchSources(), {
      opendota: async () => {
        const raw = await fetchWithRetry(`${OPENDOTA_API}/matches/${matchId}`, 4, 1000, {
          ...options, timeoutMs: options.timeoutMs ?? 25000,
        });
        const data = { ...raw, opendota_fetched_at: new Date().toISOString() };
        matchStore?.putMatch(matchId, data); // only if parsed; fire-and-forget
        return data;
      },
      steam_gc: () => steamGc.fetchMatch(matchId, { signal: options.signal }),
      stratz: () => stratz.fetchMatch(matchId, { signal: options.signal }),
    }, {
      signal: options.signal,
      onFallback: (from, to, err) => console.warn(`[upstream] match ${matchId}: ${from} failed (${err?.status ?? err?.message ?? err}); trying ${to}`),
    });
    return value;
  },
  log: (msg) => console.warn(`[match-detail-cache] ${msg}`),
});

async function getMatchDetail(matchId, fetchOptions = {}) {
  return matchDetailCache.get(matchId, fetchOptions);
}

// OpenDota POST /request/{match_id} dedup/rate-limit state (per match),
// plus global/per-client submission budgets (env-tunable) so a single client
// or an OpenDota outage cannot amplify into a stream of parse submissions.
function envPositiveInt(name, fallback, max) {
  // Number-based parsing (parsePositiveInt): parseInt('1e9') === 1 would
  // silently turn scientific-notation env values into 1; non-decimal literals
  // ('0x1F40' / '0o17' / '0b101') fall back, and `max` clamps the ceiling.
  return parsePositiveInt(process.env[name], fallback, max != null ? { max } : undefined);
}

const parseRequestTracker = createParseRequestTracker();
const parseRequestBudget = createParseRequestBudget({
  globalMax: envPositiveInt('PARSE_BUDGET_GLOBAL_MAX', 10, 100),
  perClientMax: envPositiveInt('PARSE_BUDGET_PER_CLIENT_MAX', 3, 20),
});
const opendotaApiKey = process.env.OPENDOTA_API_KEY || '';

// Submission flow lives in lib (fully injected, unit-tested). Client-disconnect
// aborts are rethrown as-is and never recorded as failures — a disconnected
// client must not leave a bogus 'failed' marker that later visitors see for the
// failure-cooldown window. The abort only downgrades the in-flight pending
// entry to a short abort-retry window (the aborted POST may never have reached
// OpenDota, so it must not hold the full success cooldown either); only real
// timeouts/upstream failures are recorded as failures.
const submitOpenDotaParse = createParseRequestSubmitter({
  tracker: parseRequestTracker,
  budget: parseRequestBudget,
  baseUrl: OPENDOTA_API,
  apiKey: opendotaApiKey,
  timeoutMs: PARSE_REQUEST_TIMEOUT_MS,
  log: (msg) => console.log(`[review:parse-request] ${msg}`),
  warn: (msg) => console.warn(`[review:parse-request] ${msg}`),
});

// The same request through our own parser (Steam GC + odota/parser), sharing
// the tracker and budget above. Used when OpenDota is not the place to ask:
// UPSTREAM_PRIMARY=steam_gc, the outage breaker is open, or the copy we hold
// already came from the GC because OpenDota could not serve this match.
const submitSelfHostedParse = steamGc && odotaParser
  ? createSelfHostedParseSubmitter({
    tracker: parseRequestTracker,
    budget: parseRequestBudget,
    steamGc,
    parser: odotaParser,
    isParsed: isMatchParsed,
    heroNpcName: (heroId) => { const slug = heroInfo(heroId).slug; return slug ? `npc_dota_hero_${slug}` : null; },
    onParsed: (matchId, match) => {
      matchDetailCache.put(matchId, match);
      matchStore?.putMatch(matchId, match);
    },
    log: (msg) => console.log(`[review:parse-request] ${msg}`),
    warn: (msg) => console.warn(`[review:parse-request] ${msg}`),
  })
  : null;
const parseGoesSelfHosted = (matchData) => Boolean(submitSelfHostedParse)
  && (upstreamPrimary.primary === 'steam_gc' || opendota.outageOpen() || matchData?.data_source === 'steam_gc');

const submitParseRequest = chooseParseSubmitter({
  openDota: submitOpenDotaParse,
  selfHosted: submitSelfHostedParse,
  useSelfHosted: parseGoesSelfHosted,
});

// Explicit parse-request endpoint — the ONLY path that calls submitParseRequest.
const handleMatchReviewParseRequest = createReviewParseRequestHandler({
  submitParseRequest,
  getMatchDetail,
  resolveClientIp,
  log: (msg) => console.log(`[review:parse-request] ${msg}`),
});


// Link preview shell (built app only; dev serves via Vite).
let builtIndexHtml;
function readBuiltIndexHtml() {
  if (builtIndexHtml === undefined) {
    try { builtIndexHtml = fs.readFileSync(path.join(__dirname, 'dist', 'index.html'), 'utf8'); } catch { builtIndexHtml = null; }
  }
  return builtIndexHtml;
}

// "Your recent games" from a Steam friend code (OpenDota 30-match history including non-significant modes,
// fallback OpenDota recentMatches, fallback Steam Web API). In-memory 60s TTL only (ADR-003: zero PII persistence).
const OPENDOTA_PLAYER_MATCHES_PROJECTION = [
  'duration', 'game_mode', 'lobby_type', 'hero_id', 'start_time',
  'kills', 'deaths', 'assists', 'gold_per_min', 'xp_per_min',
  'last_hits', 'hero_damage', 'tower_damage', 'lane_role',
  'is_roaming', 'party_size', 'average_rank', 'leaver_status',
].map((f) => `project=${f}`).join('&');

const recentService = createRecentService({
  fetchRecent: async (id) => {
    const { source, value } = await fetchFromSources(recentSources(), {
      opendota: async () => {
        try {
          const rows = await fetchWithRetry(
            `${OPENDOTA_API}/players/${id}/matches?limit=30&significant=0&${OPENDOTA_PLAYER_MATCHES_PROJECTION}`,
            1,
            1000,
            { timeoutMs: 10000 },
          );
          if (Array.isArray(rows)) return rows;
        } catch (err) {
          // Fall back to OpenDota recentMatches (20 games) if /matches projection fails transiently.
          if (err?.status === 404 || err?.status === 429) throw err;
        }
        return fetchWithRetry(`${OPENDOTA_API}/players/${id}/recentMatches`, 1, 1000, { timeoutMs: 10000 });
      },
      steam_web_api: () => steamWebApi.fetchRecent(id),
    }, { onFallback: (from, to, err) => console.warn(`[upstream] recent: ${from} failed (${err?.status ?? err?.message ?? err}); trying ${to}`) });
    return { rows: value, source };
  },
});
// Public player identity card (persona name, Steam avatar, rank tier) + Steam vanity URL resolution.
const playerProfileService = createPlayerProfileService({
  fetchOpenDotaPlayer: (id) => fetchWithRetry(`${OPENDOTA_API}/players/${id}`, 1, 500, { timeoutMs: 6000 }),
  fetchSteamSummary: steamWebApi ? (id) => steamWebApi.fetchPlayerSummary(id) : null,
  resolveVanity: steamWebApi ? (vanity) => steamWebApi.resolveVanityUrl(vanity) : null,
});
// Shared agent bucket (GCS, objects under agent/): used for traces, reviews, parse claims, and shared UTC-daily caps.
const agentBlobs = (() => {
  const name = (process.env.AGENT_BUCKET || '').trim();
  if (!name) return null;
  try { return createBucketStore(createGcsBucket(name), 'agent/'); } catch (err) { console.warn(`WARNING: AGENT_BUCKET ignored (${err?.message ?? err})`); return null; }
})();
const agentDailyCap = (name, limit) => (agentBlobs
  ? createSharedDailyCap({ blobs: agentBlobs, name, limit, log: (msg) => console.warn(`[agent] ${msg}`) })
  : createSlots({ limit, windowMs: 86_400_000 }));
const agentCallerDailyCap = (name, limit) => (agentBlobs
  ? createSharedCallerDailyCap({ blobs: agentBlobs, name, limit, salt: process.env.AGENT_DAILY_CAP_SALT || process.env.AGENT_BUCKET || 'dota2ai', log: (msg) => console.warn(`[agent] ${msg}`) })
  : createSlots({ limit, windowMs: 86_400_000 }));
// A day's short answers on this site's model (the review chat and the patch advisor), one
// count shared across instances via GCS when AGENT_BUCKET is set (fail-closed on store errors; #453).
const answersDaily = agentDailyCap('chat', envPositiveInt('AGENT_CHAT_DAILY_MAX', 2000, 100000));
const answersLlmLimit = withDailyCap(reviewLlmLimit, answersDaily);

// The review agent: replay → trace → deep review → chat (lib/agent).
// Storage: AGENT_BUCKET (GCS, objects under agent/) or AGENT_TRACE_DIR /
// AGENT_REVIEW_DIR on disk. Parsing: TRACE_WORKER_URL (the private worker,
// scripts/trace-worker.mjs) or, on a machine that has the extractor,
// DOTA_EXTRACT_BIN in process. With none of these every match answers
// "no parsed replay" and nothing can be started.
// Model: Gemini 4 Neon (GEMINI_API_KEY → gemini-4-neon) primary, DeepSeek (DEEPSEEK_API_KEY → deepseek-flash) fallback.
const agentOffer = agentModels(process.env);
// Readers' words on a review's findings (lib/agent/feedback.js): objects under agent/feedback/ in the same
// bucket, or files in AGENT_REVIEW_DIR/feedback. With neither, the page's buttons are answered "not kept here".
const agentFeedbackBlobs = (() => {
  const name = (process.env.AGENT_BUCKET || '').trim();
  if (name && agentBlobs) { try { return createBucketStore(createGcsBucket(name), 'agent/feedback/'); } catch { return null; } }
  return process.env.AGENT_REVIEW_DIR ? createFileStore(path.join(process.env.AGENT_REVIEW_DIR, 'feedback')) : null;
})();
// Where traces are kept, or null: without it nothing can be parsed, whatever else is configured.
const agentTraceBlobs = agentBlobs ?? (process.env.AGENT_TRACE_DIR ? createFileStore(process.env.AGENT_TRACE_DIR) : null);
const agentTraces = createTraceStore(agentTraceBlobs);
// Persistent `.dem` replay archive (GCS `replays/` or local `AGENT_REPLAY_DIR`; disabled with REPLAY_ARCHIVE_DISABLED=1).
const agentReplayArchive = createReplayArchiveFromEnv(process.env, { log: (msg) => console.warn(`[agent-archive] ${msg}`) });
// The replay address: the match record's, else the game coordinator's (when a retriever is configured).
const agentReplaySource = createReplaySource({ getMatchDetail, gc: steamGc, log: (msg) => console.warn(`[agent] ${msg}`) });
const agentPipeline = (() => {
  const worker = (process.env.TRACE_WORKER_URL || '').trim();
  if (worker && agentTraceBlobs) {
    const audience = (process.env.TRACE_WORKER_AUDIENCE || '').trim();
    // TRACE_WORKER_FALLBACK_URL: the same worker in another region, asked when the first could not download a replay.
    const spare = (process.env.TRACE_WORKER_FALLBACK_URL || '').trim();
    const fallback = spare ? { url: spare, auth: createIdTokenProvider({ audience: (process.env.TRACE_WORKER_FALLBACK_AUDIENCE || spare).trim() }) } : null;
    const preferFallbackForCn = process.env.TRACE_WORKER_PREFER_FALLBACK_CN === '1';
    return createRemotePipeline({ url: worker, getMatchDetail: agentReplaySource, archive: agentReplayArchive, auth: audience ? createIdTokenProvider({ audience }) : undefined, fallback, preferFallbackForCn, log: (msg) => console.warn(`[agent] ${msg}`), stageLog: (line) => console.log(line) });
  }
  const bin = process.env.DOTA_EXTRACT_BIN || '';
  const uploadBucketName = (process.env.AGENT_BUCKET || '').trim();
  const uploadBucket = uploadBucketName && agentBlobs ? (() => { try { return createGcsBucket(uploadBucketName); } catch { return null; } })() : null;
  return bin && agentTraceBlobs ? createTracePipeline({ getMatchDetail: agentReplaySource, extractorBin: bin, store: agentTraces, archive: agentReplayArchive, ...(uploadBucket ? { uploadBucket } : {}), log: (msg) => console.warn(`[agent] ${msg}`), stageLog: (line) => console.log(line) }) : null;
})();
// AGENT_TASKS_QUEUE (projects/<p>/locations/<l>/queues/<q>) + AGENT_RUN_URL (this service's own https
// origin) + AGENT_RUN_SA (the service account the queue calls back as): a started parse or review is queued
// and runs inside the request that delivers it (lib/agent/tasks.js), so a deploy does not end it. Without
// all three it runs in the background of the instance that started it.
const agentTasks = (() => {
  const queue = (process.env.AGENT_TASKS_QUEUE || '').trim();
  const url = (process.env.AGENT_RUN_URL || '').trim().replace(/\/+$/, '');
  const serviceAccount = (process.env.AGENT_RUN_SA || '').trim();
  if (!queue && !url && !serviceAccount) return null;
  if (!/^projects\/[^/]+\/locations\/[^/]+\/queues\/[^/]+$/.test(queue) || !/^https:\/\/[^/]+$/.test(url) || !serviceAccount.includes('@')) {
    console.warn('WARNING: AGENT_TASKS_QUEUE / AGENT_RUN_URL / AGENT_RUN_SA ignored (all three are needed, well formed)');
    return null;
  }
  console.log('INFO: agent parses and reviews are queued (Cloud Tasks) and run inside their own request.');
  return { dispatch: createTaskDispatcher({ queue, url, serviceAccount }), auth: createTaskAuth({ audience: url, serviceAccount }) };
})();
// One client per offered model. The default one also answers the patch advisor.
// A model that writes slowly is given longer to finish: those timed took four to ten times as long as DeepSeek
// (models.js). By what the model is, whether or not it is this server's default.
// Live site failover chain: Gemini (`gemini-4-neon`) primary → DeepSeek (`deepseek-flash`) fallback.
// When Gemini cannot answer (out of credit, refused key, outage, or daily cap), DeepSeek answers seamlessly (lib/agent/failover.js).
const agentPrimaries = primaryProviders(process.env);
const parseOutOfCreditRestMs = (rawVal) => {
  const raw = Number(rawVal);
  if (Number.isFinite(raw) && raw >= 60_000 && raw <= 24 * 60 * 60_000) return Math.round(raw);
  return DEFAULT_OUT_OF_CREDIT_REST_MS;
};
const makeSharedProviderCooldown = (provider) => {
  const bucketName = (process.env.AGENT_BUCKET || '').trim();
  if (!bucketName || !agentBlobs) return null;
  try {
    return createSharedCooldown({
      bucket: createGcsBucket(bucketName),
      key: `agent/ratelimit/${provider}-cooldown.json`,
      refreshMs: 5000,
      log: (msg) => console.warn(`[agent-cooldown:${provider}] ${msg}`),
    });
  } catch (err) {
    console.warn(`WARNING: ${provider} shared cooldown disabled (${err?.message ?? err})`);
    return null;
  }
};
const geminiPrimaryOk = agentPrimaries.some((p) => p.ok && p.provider === 'gemini');
const geminiDailyBudget = (() => {
  const cap = Number(process.env.GEMINI_DAILY_USD_CAP);
  // Gemini 4 Neon standard rates: $3.00/1M uncached input, $0.15/1M cached input, $15.00/1M output (incl. thinking).
  return Number.isFinite(cap) && cap > 0
    ? { capUsd: cap, inputPerMillionUsd: 3.0, cachedInputPerMillionUsd: 0.15, outputPerMillionUsd: 15.0 }
    : null;
})();
const agentProviderOptions = {
  gemini: {
    outOfCreditMs: parseOutOfCreditRestMs(process.env.GEMINI_OUT_OF_CREDIT_REST_MS),
    sharedCooldown: geminiPrimaryOk ? makeSharedProviderCooldown('gemini') : null,
    dailyBudget: geminiDailyBudget,
  },
};
/** The balance monitor, made below with what the engines say; the engines ask it only once a review runs. */
let agentBalance = null;
const agentBuilt = buildAgentEngines({
  offer: agentOffer,
  primaries: agentPrimaries,
  providerOptions: agentProviderOptions,
  clientFor: (m) => new OpenAI({ baseURL: m.baseURL, apiKey: m.apiKey }),
  slowMaxMs: SLOW_REVIEW_MAX_MS,
  // Room for a thinking model's reasoning and a whole review in one reply (agentTruncation.test.ts).
  maxTokens: 32_768,
  // DeepSeek's account read as empty: it does not write a review another provider could not begin either.
  ownBarred: (id) => agentBalance?.exhausted(id) === true,
  log: (msg) => console.warn(`WARNING: [agent] ${msg}`),
});
getFailoverStatus = () => agentBuilt.failoverStatus();
const agentEngines = agentBuilt.engines;
const agentDefaultEngine = agentOffer.default ? agentEngines[agentOffer.default] : null;
const agentComplete = agentDefaultEngine ? agentDefaultEngine.complete : null;
console.log(`INFO: review models offered: ${agentOffer.models.map((m) => m.id).join(', ') || 'none'}${agentOffer.default ? ` (default ${agentOffer.default})` : ''}`);
// Said by provider and by the variable that is missing, never by a value (a model name is somebody's to choose).
if (agentBuilt.firstFor) console.log(`INFO: failover chain for ${agentBuilt.firstFor}: ${agentBuilt.chain.join(' -> ')}.`);
for (const p of agentPrimaries) {
  if (!p.ok) {
    console.warn(`WARNING: ${p.provider ?? 'primary'} is not asked first (${p.error}${p.needs ? `: ${p.needs}` : ''})`);
  } else if (!agentBuilt.chain.includes(p.provider)) {
    console.warn(`WARNING: ${p.provider} is not asked first (the default model is not offered, or its model name collides with another provider)`);
  }
}
// Named by id and by the variable that is missing or wrong, never by a value.
for (const m of agentOffer.skipped) console.warn(`WARNING: review model ${m.id} not offered (${m.error}${m.needs ? `: ${m.needs}` : ''})`);
const balanceMonitor = process.env.AGENT_BALANCE_CHECK === '0' ? null : createBalanceMonitor({
  models: agentOffer.models,
  billedNow: agentBuilt.billedNow,
  warnBelow: Number.isFinite(Number(process.env.AGENT_BALANCE_WARN)) ? Number(process.env.AGENT_BALANCE_WARN) : undefined,
  pauseBelow: Number.isFinite(Number(process.env.AGENT_BALANCE_PAUSE)) ? Number(process.env.AGENT_BALANCE_PAUSE) : undefined,
  log: (msg) => console.warn(`WARNING: [agent] ${msg}`),
});
agentBalance = balanceMonitor;
balanceMonitor?.start();
const agentDemUpload = (() => {
  const bucket = (process.env.AGENT_BUCKET || '').trim();
  const sa = (process.env.AGENT_UPLOAD_SA || process.env.AGENT_RUN_SA || '').trim();
  if (!bucket || !sa.includes('@')) return null;
  return { bucket, serviceAccountEmail: sa };
})();
const agentService = createAgentService({
  traces: agentTraces,
  pipeline: agentPipeline,
  archive: agentReplayArchive,
  demUpload: agentDemUpload,
  reparseOldTraces: process.env.AGENT_REPARSE_OLD_TRACES !== '0',
  dispatch: agentTasks?.dispatch ?? null,
  models: agentEngines,
  defaultModel: agentOffer.default,
  modelMeta: agentBuilt.modelMeta,
  balanceMonitor,
  docs: agentBlobs ? createJsonStore(agentBlobs) : (process.env.AGENT_REVIEW_DIR ? createJsonStore(createFileStore(process.env.AGENT_REVIEW_DIR)) : null),
  feedback: agentFeedbackBlobs ? createJsonStore(agentFeedbackBlobs) : null,
  feedbackLog: (record) => console.log(JSON.stringify({ type: 'finding_feedback', ...record })),
  manifestSecret: resolveChatManifestSecret(process.env) ?? undefined,
  getMatchDetail,
  recent: recentService,
  log: (msg) => console.warn(`[agent] ${msg}`),
});
// Structured chat question logs (lib/chatLog.js): stdout JSON (`type: 'chat_log'`) + best-effort
// persistence under chat-logs/ in AGENT_BUCKET or AGENT_REVIEW_DIR/chat-logs.
const chatLogBlobs = (() => {
  const name = (process.env.AGENT_BUCKET || '').trim();
  if (name && agentBlobs) { try { return createBucketStore(createGcsBucket(name), 'chat-logs/'); } catch { return null; } }
  return process.env.AGENT_REVIEW_DIR ? createFileStore(path.join(process.env.AGENT_REVIEW_DIR, 'chat-logs')) : null;
})();
const chatLogger = createChatLogger({
  store: chatLogBlobs ? createJsonStore(chatLogBlobs) : null,
  emit: (line) => console.log(line),
  log: (msg) => console.warn(`[chat-log] ${msg}`),
});
const agentArchiveScheduler = process.env.AGENT_PREARCHIVE_ENABLED === '1' && agentPipeline
  ? (() => {
    const preArchiveDailyMax = envPositiveInt('AGENT_PREARCHIVE_DAILY_MAX', DEFAULT_PREARCHIVE_DAILY_MAX, 500);
    return createArchiveScheduler({
      service: agentService,
      recent: recentService,
      traces: agentTraces,
      dailyMax: preArchiveDailyMax,
      dailyCap: agentBlobs ? agentDailyCap('prearchive', preArchiveDailyMax) : null,
      log: (msg) => console.warn(`[agent-prearchive] ${msg}`),
    });
  })()
  : null;
// A deploy or scale-down stops the instance with SIGTERM and ten seconds of grace. A review running here
// cannot finish in that time: say so in its marker, so the next instance (or the queue) starts it again
// instead of reporting "running" until the marker goes stale. Requests already here are not cut off at once:
// the server stops taking new connections and exits when they are done, or after 8.5 s at the latest.
let httpServer = null;
process.once('SIGTERM', () => {
  balanceMonitor?.stop();
  agentArchiveScheduler?.stop();
  const marked = Promise.race([agentService.shutdown(), new Promise((r) => setTimeout(r, 5000))]).catch(() => {});
  const exit = () => marked.finally(() => process.exit(0));
  setTimeout(exit, 8500).unref();
  if (!httpServer) return void exit();
  httpServer.close(exit);
  httpServer.closeIdleConnections?.();
});
const parseDailyMax = Number(process.env.AGENT_PARSE_DAILY_MAX) > 0 ? Number(process.env.AGENT_PARSE_DAILY_MAX) : 300;
const reviewDailyMax = envPositiveInt('AGENT_REVIEW_DAILY_MAX', 0, 100000);
const reviewCallerDailyMax = process.env.AGENT_REVIEW_CALLER_DAILY_MAX === '0'
  ? 0
  : envPositiveInt('AGENT_REVIEW_CALLER_DAILY_MAX', 2, 10000);
const chatCallerDailyMax = envPositiveInt('AGENT_CHAT_CALLER_DAILY_MAX', 0, 10000);
const reviewCallerDaily = reviewCallerDailyMax > 0 ? agentCallerDailyCap('caller-review', reviewCallerDailyMax) : null;
const chatCallerDaily = chatCallerDailyMax > 0 ? agentCallerDailyCap('caller-chat', chatCallerDailyMax) : null;
const byokFactory = process.env.AGENT_BYOK_ENABLED === '0'
  ? null
  : createByokFactory({
    clientFor: ({ baseURL, apiKey }) => new OpenAI({ baseURL, apiKey }),
    env: process.env,
    maxTokens: 32_768,
  });
const byokReviewGuard = byokFactory ? createByokConcurrencyGuard({ perCallerMax: 2, globalMax: 20 }) : null;
const byokChatGuard = byokFactory ? createByokConcurrencyGuard({ perCallerMax: 4, globalMax: 40 }) : null;
const byokAuthFailLimiter = byokFactory ? createSlots({ limit: 5, windowMs: 600_000 }) : null;
const agentRouter = createAgentRouter({
  service: agentService,
  getMatchDetail,
  mapError: mapOpenDotaFetchError,
  recent: recentService,
  playerProfile: playerProfileService,
  archiveScheduler: agentArchiveScheduler,
  page: { html: readBuiltIndexHtml, review: (matchId, hero, lang, model) => agentService.peek(matchId, hero, lang, model) },
  runAuth: agentTasks?.auth ?? null,
  resolveClientIp,
  llm: reviewLlmLimit,
  parseDailyMax,
  parseDaily: agentDailyCap('parse', parseDailyMax),
  uploadSignDailyMax: parseDailyMax,
  uploadSignDaily: agentDailyCap('upload-sign', parseDailyMax),
  // What this site pays its model for in a day and an hour (web and MCP replay_review alike); past it the
  // refusal points at the DSH plugin and agents, which run on the reader's own model.
  reviewDailyMax: reviewDailyMax || undefined,
  reviewDaily: reviewDailyMax > 0 ? agentDailyCap('review', reviewDailyMax) : null,
  reviewCallerDailyMax: reviewCallerDailyMax || undefined,
  reviewCallerDaily,
  reviewHourlyMax: envPositiveInt('AGENT_REVIEW_HOURLY_MAX', 60, 10000),
  chatCallerDaily,
  chatDaily: answersDaily,
  byok: byokFactory,
  byokReviewGuard,
  byokChatGuard,
  byokAuthFailLimiter,
  modelHourlyMax: Number(process.env.AGENT_MODEL_HOURLY_MAX) > 0 ? Number(process.env.AGENT_MODEL_HOURLY_MAX) : undefined,
  guard: (req) => { const g = validateReviewPostRequest(req); return g.ok ? g : { ok: false, status: g.status, error: g.errorEn }; },
  log: (msg) => console.warn(`[agent] ${msg}`),
  chatLog: chatLogger.record,
});
app.use(agentRouter);

// The patch advisor: what the current patch changed and how heroes are doing since (lib/patch). Its chat
// calls the same model under the same budget as the review's.
// Valve's datafeed, read for the home page's patch news and the advisor's notes alike (one cache).
const valveFetch = createValveFetch();
// The advisor's notes follow Valve's newest release (7.42 + 7.42a + …); the committed snapshot until then.
const patchLiveNotes = process.env.PATCH_LIVE_NOTES_DISABLED === '1' ? null : createLiveNotes({ fetchJson: valveFetch, log: (msg) => console.warn(`[patch] ${msg}`) });
void patchLiveNotes?.ensure(0);
app.use(createPatchRouter({
  engine: agentDefaultEngine,
  complete: agentComplete,
  liveNotes: patchLiveNotes,
  // Home page patch news, live from Valve; the model only picks which of Valve's lines to show, once per patch (kept in AGENT_BUCKET).
  news: process.env.PATCH_NEWS_DISABLED === '1' ? null : createPatchNews({
    fetchJson: valveFetch,
    complete: agentComplete,
    store: agentBlobs ? createJsonStore(agentBlobs) : null,
    log: (msg) => console.warn(`[patch] ${msg}`),
  }),
  resolveClientIp,
  llm: answersLlmLimit,
  chatCallerDaily,
  byok: byokFactory,
  byokGuard: byokChatGuard,
  byokAuthFailLimiter,
  guard: (req) => { const g = validateReviewPostRequest(req); return g.ok ? g : { ok: false, status: g.status, error: g.errorEn }; },
  log: (msg) => console.warn(`[patch] ${msg}`),
  chatLog: chatLogger.record,
}));

// Homepage feedback / suggestion box (lib/siteFeedback.js): persisted under site-feedback/ in the bucket or AGENT_REVIEW_DIR.
const siteFeedbackBlobs = (() => {
  const name = (process.env.AGENT_BUCKET || '').trim();
  if (name && agentBlobs) { try { return createBucketStore(createGcsBucket(name), 'site-feedback/'); } catch { return null; } }
  return process.env.AGENT_REVIEW_DIR ? createFileStore(path.join(process.env.AGENT_REVIEW_DIR, 'site-feedback')) : null;
})();
app.use(createSiteFeedbackRouter({
  store: siteFeedbackBlobs ? createJsonStore(siteFeedbackBlobs) : null,
  resolveClientIp,
  guard: (req) => { const g = validateReviewPostRequest(req); return g.ok ? g : { ok: false, status: g.status, error: g.errorEn }; },
  log: (msg) => console.log(`[site-feedback] ${msg}`),
}));

// Remote MCP endpoint (/mcp) and agent discovery doc (/llms.txt).
const mcpRequestApis = new WeakMap();
const mcpApiForRequest = (req, res) => {
  let api = mcpRequestApis.get(req);
  if (!api) {
    api = agentRouter.forRequest(req, res);
    mcpRequestApis.set(req, api);
  }
  return api;
};
attachMcp(app, {
  coachForRequest: (req, res) => mcpApiForRequest(req, res),
  // MCP replay_review: the agent's deep review, under the same per-caller limits as the page (lib/agent/replayTool.js).
  replayForRequest: (req, res) => { const api = mcpApiForRequest(req, res); return { review: (args) => replayReview(api, args) }; },
});
app.get('/llms.txt', (_req, res) => res.type('text/plain').send(LLMS_TXT));

// Explicit OpenDota parse submission — the ONLY path that calls submitParseRequest
// (facts load and review stream report parse status read-only). GET gets a JSON
// 405 so it never falls through to the SPA index.html fallback.
app.post('/api/review/:matchId/parse-request', asyncHandler(handleMatchReviewParseRequest));
app.get('/api/review/:matchId/parse-request', rejectParseRequestGet);

// Client identity for the feedback rate limit and the parse-request budget.
// TRUSTED_PROXY_HOPS is an exact topology count (not a tunable): it must equal
// the number of trusted proxies appending to X-Forwarded-For. Production is a
// Cloud Run domain mapping (dota2.ai → Google Front End, no external LB): GFE
// appends exactly one entry — the client — so the default is 1.
//   1 (default) = Cloud Run direct/domain-mapped traffic
//   2           = an external HTTPS load balancer in front (appends
//                 "<client-ip>,<lb-ip>")
//   +1 per extra fronting proxy (IAP / API Gateway / CDN). Over-counting lets
//   clients spoof their IP; under-counting collapses users into one bucket.
//   XFF is only consulted when the TCP peer is private/loopback
//   (see lib/clientIp.js).
const trustedProxyHops = parseTrustedProxyHops(process.env.TRUSTED_PROXY_HOPS);

function resolveClientIp(req) {
  return resolveClientIpFromParts({
    peerAddress: req.socket?.remoteAddress || req.connection?.remoteAddress,
    forwardedFor: req.headers['x-forwarded-for'],
    trustedProxyHops,
  });
}

// ============ Analytics events (轻量埋点) ============
// POST /api/events { event, props, anonId }: 白名单事件、props 标量清洗
// （无自由文本）、anonId 短标识。只输出一条结构化 JSON 日志（type:
// 'analytics'）；IP 仅用于限流，绝不写入日志。校验在 lib/analyticsEvents.js。
const analyticsRateLimiter = createAnalyticsRateLimiter();

app.get('/api/events', (_req, res) => {
  res.status(405).json({ ok: false, error: 'Use POST' });
});

app.post('/api/events', (req, res) => {
  const validated = validateAnalyticsEvent(req.body);
  if (!validated.ok) {
    return res.status(400).json({ ok: false, error: validated.error });
  }

  // 客户端 IP 只作限流键（IPv6 按 /64 聚合），不进入任何持久化输出（无 IP、无 UA、无自由文本）。
  if (!analyticsRateLimiter.tryConsume(rateLimitKey(resolveClientIp(req)))) {
    return res.status(429).json({ ok: false, error: 'rate limited' });
  }

  console.log(JSON.stringify({
    type: 'analytics',
    event: validated.event,
    props: validated.props,
    anonId: validated.anonId,
    ...(validated.internal ? { internal: true } : {}),
    ts: new Date().toISOString(),
  }));
  return res.status(202).json({ ok: true });
});

// URLs that are not pages any more (lib/matchPathRedirect.js), before
// static/SPA: /match/:id → /r/:id; /new, /m, /legacy → / (keeping ?lang).
// Unknown or removed API paths are a JSON 404, never the SPA's index.html.
app.use('/api', (req, res) => res.status(404).json({ code: 'not_found', error: 'No such API endpoint' }));

app.use(retiredPathRedirect);
app.get('/match/:id', matchPathRedirect);

app.use(express.static(path.join(__dirname, 'dist')));
// A missing build file 404s instead of becoming index.html (lib/staticNotFound.js).
app.use(staticNotFound());

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});

// Catch-all Express error handler: ensures forwarded async route errors return
// a generic JSON 500 instead of Express's default HTML error page.
app.use(internalErrorHandler());

// The example reviews a first visitor is sent to are asked for before this instance takes requests, if this
// prompt version has none yet (lib/agent/showcase.js). Before, not after: Cloud Run gives an instance CPU
// while it starts and then only while a request is in flight (cpu-throttling), and this is a few store
// reads and queue calls (the reviews run in their own queued requests). At most 5 s; off with
// AGENT_SHOWCASE_WARM=0.
const showcaseWarm = process.env.AGENT_SHOWCASE_WARM === '0'
  ? Promise.resolve()
  : Promise.race([warmShowcase(agentService, { log: (msg) => console.warn(`[agent] ${msg}`) }), new Promise((r) => { setTimeout(r, 5000).unref(); })]);
showcaseWarm.finally(() => {
  httpServer = app.listen(PORT, HOST, () => {
    console.log(`Server is running on http://${HOST}:${PORT}`);
    console.log(`Health check available at http://${HOST}:${PORT}/health`);
  });
});

// Warm-load OpenDota constants at startup so /api/health does not report
// degraded until first request (non-blocking, retried on failure).
warmLoadOpenDotaConstants();
