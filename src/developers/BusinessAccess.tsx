import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { MCP_URL, accessSnippets } from '../coach/accessSnippets';
import { CopyButton } from '../coach/HomeBlocks';
import { GITHUB_REPO_URL } from '../coach/HomeFeedback';
import type { Bi } from '../coach/types';
import { useLang } from '../coach/ui';

export const businessTitle = {
  en: 'Business integrations', zh: '企业接入', ru: 'Интеграция для бизнеса', es: 'Integración para empresas',
};

const T = {
  intro: {
    en: 'Try the same match in a results page or a team bot. Both examples read the scoreboard without starting an AI review.',
    zh: '用同一场比赛试做赛后战报或战队机器人。两个示例只读记分板，不会启动 AI 复盘。',
    ru: 'Возьмите один матч для страницы результатов или командного бота. Оба примера читают таблицу матча и не запускают ИИ-разбор.',
    es: 'Prueba la misma partida en una página de resultados o un bot de equipo. Ambos ejemplos leen el marcador sin iniciar un análisis con IA.',
  },
  http: {en:'HTTP · Results page',zh:'HTTP · 赛后战报',ru:'HTTP · Результаты',es:'HTTP · Resultados'},
  mcp: {en:'MCP · Team bot',zh:'MCP · 战队机器人',ru:'MCP · Бот команды',es:'MCP · Bot de equipo'},
  terminal: {
    en: 'Run this in a terminal. The hosted endpoint requires no API key and limits requests per caller.',
    zh: '在终端运行这条命令。托管接口无需 API Key，按调用方限流。',
    ru: 'Выполните команду в терминале. Ключ API не нужен. Действует лимит запросов на клиента.',
    es: 'Ejecuta el comando en la terminal. No hace falta clave API. Las solicitudes se limitan por cliente.',
  },
  sdk: {
    en: 'Connect an MCP client to {url} over Streamable HTTP. Pass this object to client.callTool() in the TypeScript SDK.',
    zh: '用 Streamable HTTP 连接 {url}。在 MCP TypeScript SDK 中，把下方对象传给已连接的 client.callTool()。',
    ru: 'Подключите клиент MCP к {url} через Streamable HTTP. Передайте этот объект в client.callTool() из TypeScript SDK.',
    es: 'Conecta el cliente MCP a {url} mediante Streamable HTTP. Pasa este objeto a client.callTool() en el SDK de TypeScript.',
  },
  check: {
    en: 'Check that {id} equals {match} and {list} contains ten players. Each kda array lists kills, deaths and assists. Keep nulls as unknowns.',
    zh: '核对返回值。{id} 应为 {match}，{list} 应有 10 名玩家。kda 数组依次为击杀、死亡、助攻。遇到 null 时保留未知状态。',
    ru: 'Проверьте, что {id} равно {match}, а в {list} десять игроков. Массив kda содержит убийства, смерти и помощи по порядку. null означает неизвестное значение.',
    es: 'Comprueba que {id} sea {match} y que {list} tenga diez jugadores. El orden de kda es bajas, muertes y asistencias. Conserva null para datos desconocidos.',
  },
  setup: {en:'Client setup',zh:'配置客户端',ru:'Настройка клиента',es:'Configurar el cliente'},
  deploy: {en:'Before deploying',zh:'商用与部署',ru:'Перед запуском',es:'Antes de publicar'},
  hosted: {
    en: 'Hosted reviews have quotas. The MCP service blocks requests from other websites to start parsing, create a review or ask the coach.',
    zh: '托管复盘有配额限制。MCP 服务会拒绝其他网站从浏览器直接发起的录像解析、新建复盘和教练追问。',
    ru: 'На сервере действуют квоты на разборы. MCP блокирует запросы из браузера с других сайтов на обработку реплея, новый разбор и вопросы тренеру.',
    es: 'Los análisis alojados tienen cuotas. El servicio MCP bloquea solicitudes del navegador desde otros sitios para procesar repeticiones, crear análisis o preguntar al entrenador.',
  },
  private: {
    en: 'For self-hosting, configure the service model key on the server and keep the replay worker private. Keep personal keys and player histories out of logs and server storage.',
    zh: '自部署时，将服务使用的模型密钥配置在服务端，录像解析服务仅内网可用。用户自己的密钥和对局历史不要写入日志或服务端存储。',
    ru: 'При самостоятельном развёртывании настройте ключ модели сервиса на сервере и закройте обработчик реплеев от внешнего доступа. Не сохраняйте личные ключи и историю матчей в логах или на сервере.',
    es: 'Si alojas el servicio, configura su clave de modelo en el servidor y mantén privado el procesador de repeticiones. No guardes claves personales ni historiales de partidas en registros o servidores.',
  },
  license: {
    en: 'The project’s code and documentation use Apache-2.0. For commercial distribution, retain LICENSE and NOTICE. Valve assets and third-party data have separate terms.',
    zh: '项目代码和文档采用 Apache-2.0。商业分发时保留 LICENSE 和 NOTICE。Valve 素材与第三方数据需另行核对授权。',
    ru: 'Код и документация проекта распространяются по Apache-2.0. При коммерческом распространении сохраните LICENSE и NOTICE. Для материалов Valve и сторонних данных действуют отдельные условия.',
    es: 'El código y la documentación del proyecto usan Apache-2.0. Conserva LICENSE y NOTICE al distribuirlos comercialmente. Los recursos de Valve y los datos de terceros tienen condiciones propias.',
  },
} satisfies Record<string,Required<Bi>>;

const readme = { en:'README.md', zh:'README.zh-CN.md', ru:'README.ru.md', es:'README.es.md' };

export function BusinessAccess({matchId}:{matchId:string}) {
  const {lang,L} = useLang();
  const {search} = useLocation();
  const [mode,setMode] = useState<'http'|'mcp'>('http');
  const mcp = mode === 'mcp';
  const code = mcp
    ? JSON.stringify({ name:'match_scoreboard', arguments:{ match_id:Number(matchId) } }, null, 2)
    : accessSnippets(matchId,undefined,lang).find(s=>s.mode==='http')!.lines[0];
  const check = L(T.check).replace('{match}',matchId)
    .replace('{id}',mcp?'structuredContent.match.id':'match.id')
    .replace('{list}',mcp?'structuredContent.roster':'players');
  return <div className="hm-ways">
    <div className="hm-ways-head">
      <h2 id="business-title">{L(businessTitle)}</h2>
      <p className="hm-dsh-pitch">{L(T.intro)}</p>
    </div>
    <div className="hm-ways-panel">
      <div className="hm-clients-wrap">
        <div className="hm-clients" role="group" aria-labelledby="business-title">
          {(['http','mcp'] as const).map(id=><button type="button" key={id} aria-pressed={mode===id}
            className={mode===id?'is-on':''} onClick={()=>setMode(id)}>{L(T[id])}</button>)}
        </div>
      </div>
      <p className="hm-ways-note">
        {mcp ? L(T.sdk).replace('{url}',MCP_URL) : L(T.terminal)}
        <Link to={{search,hash:'#ways-'+mode}}>{mcp?L(T.setup):'HTTP API'} ↗</Link>
      </p>
      <div className="hm-code">
        <pre tabIndex={0}><code>{code}</code></pre>
        <CopyButton text={code} label={mcp?'match_scoreboard':'curl'}/>
      </div>
      <p className="hm-ways-note" aria-live="polite">{check}</p>
      <div className="hm-dsh-step-body">
        <strong>{L(T.deploy)}</strong>
        <p>{L(T.hosted)}</p>
        <p>{L(T.private)}</p>
        <p className="hm-ways-note">{L(T.license)}
          {[readme[lang],'LICENSE','NOTICE'].map(file=><a key={file} target="_blank" rel="noopener noreferrer"
            href={GITHUB_REPO_URL+'/blob/main/'+file}>{file} ↗</a>)}
        </p>
      </div>
    </div>
  </div>;
}
