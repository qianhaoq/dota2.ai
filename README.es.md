<div align="center">

<a href="https://dota2.ai/r/9100904020?lang=es&hero=beastmaster">
  <img src="docs/assets/hero-banner.es.svg" alt="dota2.ai — Ve tu replay .dem. Demuestra cada palabra." width="100%">
</a>

<br>

[![CI](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml/badge.svg)](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml)
[![Dota 2 Parche 7.42 / 7.42a](https://img.shields.io/badge/Dota%202-7.42%20%2F%207.42a-c23c2a.svg)](https://www.dota2.com/patches/7.42)
[![Plugin DeepSeek Harness](https://img.shields.io/npm/v/%40qianhaoq%2Fdsh-dota2ai?label=DeepSeek%20Harness%20Plugin&color=4d6bfe)](https://www.npmjs.com/package/@qianhaoq/dsh-dota2ai)
[![Licencia: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-d6b46a.svg)](LICENSE)

[**Qué muestra**](#qué-te-muestra-dota2ai) · [**Partida real (`#9100904020`)**](#una-partida-real-de-dem-al-veredicto) · [**4 formas de usarlo**](#cuatro-formas-de-usar-dota2ai) · [**Cómo funciona**](#cómo-funciona-y-garantías-de-ingeniería) · [**Desarrollo local**](#autoalojamiento-y-desarrollo) · [**Contacto**](#código-abierto-comentarios-y-contacto) · [**English**](README.md) · [**简体中文**](README.zh-CN.md) · [**Русский**](README.ru.md)

</div>

---

**dota2.ai** es un entrenador de Dota 2 que repasa tus partidas (`v177`). Pregúntale «¿Me daba tiempo a usar el rugido contra PA?» o pega solo el ID. Tiene **23 herramientas de consulta** para revisar las composiciones, las líneas, la economía, los objetos, las habilidades y las peleas antes de elegir qué decisiones enseñarte.

Introduce solo el ID para abrir el análisis. Con la cuenta vinculada, el entrenador empieza por tu héroe. En los demás casos se indica la perspectiva elegida. El entrenador puede empezar por la pelea decisiva y volver atrás para buscar la causa. Elige a cualquiera de los diez héroes para ver sus definitivas, bajas y muertes. En «Esta jugada» puedes comparar los objetos y hechizos usados con los periodos de control. El registro de combate no indica qué teclas intentó pulsar el jugador.

**¿Grabaste la partida con Steam?** Introduce el ID en el [panel local de DSH](packages/dsh/README.md#steam-game-recording). El entrenador elige las jugadas a partir de la repetición. Al iniciar el recorrido, la grabación de tu pantalla se detiene en cada decisión clave. Los tramos sin vídeo se muestran en el mapa táctico. La grabación se queda en tu dispositivo, fuera del modelo y de los enlaces compartidos. Pulsa Esc o arrastra la barra de tiempo para tomar el control.

[¿Por qué saltó PA sobre Sky?](https://dota2.ai/r/9100904020?hero=beastmaster&t=1832.9&film=phantom_assassin&lang=es) Cambia entre las cámaras de Beastmaster y PA en el mismo segundo. El ejemplo incluye seis jugadas comentadas por separado y once vídeos del cliente sin sonido. En otras partidas se muestra vídeo cuando existe una grabación autorizada. El mapa y el 3D usan datos del replay. Cambiar de cámara no gasta cuota. La grabación de espectador no demuestra quién podía ver a quién.

Si el entrenador gratuito está en pausa, puedes seguir viendo la repetición. Una lección destacada se abre en el momento de la decisión. En otras partidas puedes ver una pelea desde el primer contacto hasta la última muerte de la secuencia o saltar a un solo hechizo. Las muertes agrupadas por tiempo pueden ocurrir en líneas distintas.

En la [partida de Beastmaster](https://dota2.ai/r/9100904020?hero=beastmaster&lang=es&t=1832.9&film=phantom_assassin), elige un héroe en **Cómo jugar con cada héroe**. Pulsa una decisión para detenerte en ese instante del vídeo del héroe o del mapa. Cambiar de personaje no inicia otro análisis. La lección se identifica como editorial. Las demás partidas muestran los roles y duelos que indique el entrenador.

El plan de partida y tus decisiones clave aparecen junto a la repetición. Debajo de la línea de tiempo puedes leer las jugadas en orden. El enlace abre la acción que elegiste aunque dos héroes lancen hechizos a la vez. El entrenador puede comprobar cuánto faltaba para tu definitiva al entrar en la pelea, a qué distancia estaban tus aliados y qué conseguisteis después.

¿Retirarse o seguir peleando? Pulsa la hora de la caída de la torre o de la primera baja para ver el momento exacto si hay un único evento que lo identifica. Selecciona a un héroe en el mapa para ver a qué distancia estaba de ti en el segundo registrado. El registro de la torre incluye esas mismas distancias. Puedes revisar quién inició, quién se llevó cada baja, cuándo se activó la BKB y en quién se usó un objeto. Iniciar un TP no confirma la llegada.

El registro de una pelea distingue el primer ataque, las posiciones de quienes participaron y la primera muerte. Puedes saltar a cada momento. La diferencia de oro indica el minuto de la medición y qué equipo iba por delante desde tu perspectiva. Al elegir una definitiva dirigida a un rival, puedes repasar sus últimos hechizos y usos de objetos. El lanzamiento por sí solo no confirma el impacto.

¿Moriste con cargas de Magic Stick? El entrenador puede comprobar si seguía en recarga y comparar el maná registrado después de tu último hechizo con el coste del siguiente.

## Repasa la partida con el entrenador

[Ver la lección ilustrada de Beastmaster en chino](https://dota2.ai/ink-replay.html). Ocho decisiones de la partida 9100904020 muestran cuándo usar el rugido y cuándo retirarse. La lección se abre sin consultar a la IA. En tu partida puedes pasar de los consejos a las jugadas citadas, consultar los datos disponibles de oro, experiencia y bajas o muertes, comparar la distancia y la vida de dos héroes segundo a segundo y abrir la galería de retratos.

1. Pulsa `/` en [Inicio](https://dota2.ai/?lang=es) y escribe `9100904020 Jugué con Beastmaster, ¿por qué irnos después de la torre?` También puedes pegar un enlace de OpenDota, Dotabuff o STRATZ. Si tu pregunta depende de tu héroe, indícalo o elígelo en la lista. Mencionar a PA como objetivo no la selecciona.
2. Haz una pregunta o empieza con el análisis del entrenador. Pulsa «Ver la jugada» para volver atrás y «Registro de partida» para comprobar los hechos. Si se conocen el origen y los límites del aturdimiento, compara el daño durante los segundos completos con el primer daño posterior. Los segundos parciales se muestran aparte. Pulsa la hora para volver al mapa. Si el entrenador señala el momento en que cayó una torre, la repetición puede empezar ahí aunque el asedio empezara antes. Pulsa la hora de la primera muerte para ver quién cayó.
3. El mapa táctico y la reconstrucción 3D comparten el reloj. Las posiciones se registran cada segundo. Los lanzamientos y efectos siguen el registro de combate. La vista global no permite saber qué veías. La web solo genera clips del cliente si hay una grabación autorizada, anonimizada y sincronizada con la partida. En 3D, selecciona un lanzamiento para encuadrar al héroe y a su objetivo. Elige un héroe para seguirlo o probar un [GLB local autorizado](docs/REPLAY_DESK.md#local-models) en esta pestaña.
4. Abre **Análisis y pruebas** para ver las composiciones, la gráfica de oro, las peleas y el marcador. El enlace incluye el ID de la partida, el héroe, el idioma, el tiempo y el evento seleccionado. Tu pregunta queda fuera del enlace. Cada visita empieza una conversación nueva. Los recordatorios fijados y las partidas recientes se guardan en tu dispositivo. Cuando el entrenador señala la mayor ventaja de oro de un tramo y la repetición confirma el minuto y la cantidad, la jugada se abre en ese minuto. El enlace al registro lleva al inicio del tramo.

**¿Tarda el resumen de la partida?** Si la repetición ya está procesada, abre un enlace con tu héroe y empieza a verla. Si mueves la barra de tiempo o cambias a 3D, conservarás tu vista cuando llegue el análisis. Si hay demasiadas solicitudes, **Cargar repetición** conserva el momento compartido y no gasta créditos de IA. Al terminar la cuenta atrás solo se habilita el botón.

**¿Agotaste los análisis gratuitos?** En una repetición cargada, elige una definitiva, muerte, baja, estructura o caída de Roshan para ver los cinco segundos anteriores y posteriores. Las preguntas tienen un cupo aparte. Si lo agotas, puedes reproducir el momento desde la pregunta o saltar a un evento cercano. Si el registro indica un aturdimiento o inmunidad a efectos negativos en ese mismo instante, también lo verás. El lanzamiento por sí solo no confirma un impacto. El reintento conserva el héroe y el instante originales. La hora de reintento es local. Nada se reenvía automáticamente.

Abre el enlace a la acción y pulsa **Ver la jugada** para ver hasta cinco segundos antes, sin generar un análisis. Al cambiar de idioma, la jugada queda en pausa en el mismo punto si la acción sigue disponible.

Si caducó la repetición, puedes elegir un análisis con datos procesados de OpenDota. El marcador final por sí solo no permite determinar tu recorrido, si podías lanzar una habilidad ni cuándo debías dejar la línea.

### Empezar por un jugador

Usa **Código de amigo** para consultar partidas públicas. Pregunta «¿Suelo entrar demasiado pronto?» y el entrenador podrá elegir partidas estándar pertinentes. Puede intentar recuperar hasta dos repeticiones que falten por pregunta e indicar las lagunas. Consultar un perfil no vincula la cuenta.

### Análisis PvE

Pega el ID de una partida de Midway of Madness o abre el [análisis PvE](https://dota2.ai/pve?lang=es&tab=review). Elige un jefe o una muerte. Si hay datos, verás equipo, engarces, fuentes de daño directo y objetos defensivos. La comparación entre peleas usa tu propio daño directo a cada jefe. El registro de bajas no identifica por sí solo la habilidad letal. Los datos pendientes aparecen como «valores en revisión».

[Parche](https://dota2.ai/patch?lang=es) muestra cambios de héroes y objetos. En [Comunidad](https://dota2.ai/community?lang=es) se comentan las jugadas. El menú Más lleva a la guía de integración y las estadísticas. Hay modos claro y oscuro en español, inglés, chino y ruso.

## ¿Cuándo se puede aprovechar el rugido?

El repositorio incluye [la partida 9100904020 de Beastmaster](https://dota2.ai/r/9100904020?hero=beastmaster&lang=es). Prueba a parar justo antes de iniciar.

- **25:06** Cae la segunda torre de arriba. Sven está abajo y Sky acaba de gastar la ulti. Beastmaster puede avisar «Torre y fuera. Guardo el rugido para cubrir a Undying». Cubrir la retirada y quedarse a pelear son dos decisiones distintas.
- **27:21** Sven empieza el TP. En **27:27** el rugido atraviesa la BKB de PA, pero ella salta sobre Sky antes de que entre Sven con la Daga. Para matarla, el rugido llegó pronto. Sven puede pedir que esperen a su salto cuando empieza el TP, antes de que Sky use Atos.
- **33:27** Beastmaster ruge a Axe, Sky encadena la ulti y Axe cae. Aquí sí llega el daño. Guardar siempre el rugido para PA dejaría escapar esta oportunidad.
- **41:55** Compara el salto y el aturdimiento. Una posición por segundo no basta para calcular en qué fotograma podías lanzar el rugido.

La demostración local usa respuestas preparadas con consultas y verificaciones reales. No necesita clave del modelo.

~~~sh
npm ci
npm run build
npm run preview:coach
~~~

Abre [Inicio local](http://127.0.0.1:4180/?lang=es) y escribe `9100904020 Jugué con Beastmaster`. Mira [la pelea de Night Stalker y Slark en el 15:40](http://127.0.0.1:4180/r/9080127650?hero=night_stalker&lang=es&t=940). Para PvE prueba `9142103400 Jugué con Sniper`. Consulta [reproducción y clips](docs/REPLAY_DESK.md) y [evaluación](evals/coach/README.md).

---

## Cómo funciona y garantías de ingeniería

<img src="docs/assets/architecture.es.svg" alt="Arquitectura de dota2.ai: el replay .dem de Valve/Perfect World se destila en una traza de ~250 KB, es investigado por 23 herramientas de consulta, validado por verifyReview en código y mostrado con pruebas recalculadas desde la traza" width="100%">

1. **Traza del replay (`packages/review-engine/src/trace`)**: los replays `.dem` de Source 2 desde Valve o Perfect World se extraen en una traza columnar compacta (posiciones de héroes a 1 Hz, lanzamientos, registro de combate, muertes, peleas, objetivos, wards, tiempos de objetos y señales opcionales Trace v5/v6: ranuras neutrales 16/17, modificadores Break/Anti-Heal/Save, telemetría de Smoke, daño/Fragmento del Tormentador, TPs interrumpidos y `exposed_to_enemy` cuando `extractor.visibility_verified === true`) y siempre se leen mediante `linkHeroNames`.
2. **23 herramientas de consulta de hechos y mecánicas (`lib/agent`)**: las herramientas devuelven hechos, referencias de mecánicas verificadas por parche y `gaps` explícitos — el modelo de IA decide qué importó más (sin reglas rígidas de culpa ni builds fijas); el resumen general (`match_brief`) se preinyecta desde el primer turno. El filtrado entre parches (`v137`) filtra entradas de la base de mecánicas según el snapshot de habilidades y objetos de la partida para que partidas de parches anteriores (p. ej. `7.41f`) conserven contramecánicas válidas sin alucinar habilidades de parches nuevos.
3. **Verificación garantizada en código (`lib/agent/review/verify.js`)**: cada marca de tiempo, estadística, porcentaje de objetos y `ref` se verifica contra las salidas reales de herramientas de esa ejecución. Las frases sin respaldo tienen 1 ronda de reparación y luego se descartan. **Lo desconocido nunca es `false`** (los datos faltantes quedan en `null` + `gaps`), **se rechazan afirmaciones sobre visión / niebla de guerra**, y **todas las tarjetas de prueba y replays 2D se recalculan desde la traza** (`lib/agent/evidence.js`), nunca se confían al texto del modelo.
4. **Base compilada de mecánicas de Dota 2 y evaluación Golden Rubric**: las mecánicas activas de habilidades/objetos se compilan y validan con `node scripts/kb-compile.mjs --check`, y la calidad de coaching se evalúa con `scripts/eval-run.mjs` y `scripts/eval-review.mjs`.

<details>
<summary><b>Ver las 23 herramientas de consulta</b></summary>

| Dominio | Herramientas |
| --- | --- |
| Partida completa y macro | `decision_points`, `economy_and_tempo`, `siege_report`, `roshan_report`, `macro_report` |
| Peleas, muertes y wards | `fight_report`, `fight_timeline`, `game_state`, `death_context`, `save_report`, `ward_report` |
| Habilidades y objetos | `ability_audit`, `skill_build`, `immunity_windows`, `item_analysis`, `power_spikes` |
| Draft y fase de líneas | `draft_and_timing`, `lane_report` |
| Eventos, distancia entre dos héroes e ingresos por fuente | `replay_query` |
| Datos del parche, mecánicas y referencias | `match_patch_data`, `mechanics_lookup`, `match_baselines` |
| Web (solo lectura, nunca citada) | `web_search` |

</details>

> **¿Cuánto tarda una revisión?** Con DeepSeek 4.1 Flash tarda **~2–3 minutos** (~45–60 s para analizar el replay y ~60–90 s de investigación y redacción). Recomendamos usar **DeepSeek Harness (DSH)** con tu propio modelo sin límites, o conectar tu propia clave BYOK en el navegador (**DeepSeek, OpenRouter, SiliconFlow, Zhipu GLM, Moonshot Kimi, Alibaba Qwen**). Cuando ya existe una revisión verificada de la versión actual en otro idioma, cambiar de idioma usa una ruta rápida de traducción + reverificación estricta.

---

## Cuatro formas de usar dota2.ai

Un único motor de revisión impulsa cuatro superficies en **Español (`es`), English (`en`), 简体中文 (`zh`) y Русский (`ru`)**:

| Superficie | Ideal para | Configuración | Clave API | Límites |
| --- | --- | --- | --- | --- |
| **[1. DeepSeek Harness Desktop](#2-deepseek-harness-desktop-qianhaoqdsh-dota2ai)** *(Recomendado)* | Revisiones privadas ilimitadas con UI integrada | Descargar app de escritorio + pegar 1 frase | Tu modelo (en DSH) | **Sin límites** — local y privado |
| **[2. Web (`dota2.ai`)](https://dota2.ai/?lang=es)** | Revisión instantánea en navegador y póster PNG | Pegar ID de partida, enlace o código de amigo | Ninguna (o tu clave BYOK: DeepSeek / OpenRouter / SiliconFlow / GLM / Kimi / Qwen) | Cupo diario gratuito del sitio. Si usas tu clave, se aplican las tarifas y los límites de tu proveedor. |
| **[3. Servidor MCP (`dota2.ai/mcp`)](#3-servidor-mcp-claude-code-claude-desktop-codex-gemini-cli-cursor-vs-code)** | Asistentes de IA, IDEs y Grok Bot | 1 comando o instalación en 1 clic | Ninguna | Misma cuota diaria alojada |
| **[4. CLI (`packages/cli`) y HTTP API](#4-cli-packagescli-y-http-api)** | Scripts, pipelines y Wiki offline de Dota 2 (`<5 ms`) | Clonar repo + `npm ci` | Ninguna | Límite por cliente |

### 1. Web (`https://dota2.ai`)

En la [web](https://dota2.ai/?lang=es) pega el ID, el enlace de la partida o un código de amigo. Puedes añadir tu pregunta en la misma línea. Elige héroe, pregunta, reproduce la jugada o comparte el informe completo.

### 2. DeepSeek Harness Desktop (`@qianhaoq/dsh-dota2ai`)

Ejecuta la interfaz completa integrada de `dota2.ai` y **12 herramientas locales de DSH** dentro de **[DeepSeek Harness](https://www.deepseek.com/harness/)** usando tu propia clave de API de DeepSeek — **sin terminal, sin colas, sin límite diario y con caché local privado (`$DSH_HOME/dota2ai`)**:

1. **Descarga y abre [DeepSeek Harness](https://www.deepseek.com/harness/)** (macOS / Windows) e inicia sesión o añade tu **DeepSeek API Key**.
2. **Pega este mensaje** en cualquier chat (instala automáticamente `@qianhaoq/dsh-dota2ai` desde npm / npmmirror):
   ```text
   Instala el plugin de coach de replays de Dota 2 @qianhaoq/dsh-dota2ai de dota2.ai en mi perfil activo de escritorio y luego dime cómo abrir dota2.ai en la barra lateral izquierda.
   ```
3. **Haz clic en `dota2.ai` en la barra lateral izquierda** para abrir la interfaz completa — o pregunta en el chat: *«Revisa mi partida de Dota 2 9100904020 — jugué Beastmaster.»* Las tarjetas del chat muestran vistas previas localizadas de la base de mecánicas (con insignias de parche y conflictos), veredictos de Player Coach (`#player-coach`) y enlaces directos a `/patch` y `/r/:matchId`.

<details>
<summary><b>Instalación en Linux / terminal (<code>dsh web</code>) y las 12 herramientas locales de DSH</b></summary>

Requiere **Node 24.9+** y DSH `0.2.x`:

```sh
npm install -g pnpm @deepseek-ai/dsh@0.2.2-rc.5
dsh plugin --profile web add @qianhaoq/dsh-dota2ai
DEEPSEEK_API_KEY=sk-... dsh web
```

Caché local compartida `$DSH_HOME/dota2ai` con 12 herramientas ([`packages/dsh`](packages/dsh/README.md)): `dota2ai_replay_review`, `dota2ai_recent_matches`, `dota2ai_match_scoreboard`, `dota2ai_replay_ask`, `dota2ai_hero_matchup`, `dota2ai_wiki_lookup`, `dota2ai_mechanics_lookup`, `dota2ai_player_history`, `dota2ai_player_trends`, `dota2ai_player_coach` (diagnóstico del jugador y rachas de derrotas en hasta 30 partidas PvP estándar), `dota2ai_patch_advisor` y `dota2ai_pve_coach` (entrenador PvE 0→1 de Circo de la Locura N5 y revisor de replays `.dem` en vivo). La interfaz integrada de DSH comparte paridad de streaming SSE con la web en chat del partido, resumen grupal (`/api/agent/:id/team-audit/stream`), pasos en vivo de Player Coach (`/api/agent/players/:id/coach`), asesor de parche (`/api/patch/chat` con `turn_manifest`) y entrenador PvE (`/api/pve/chat`).

**Opción de héroe entrenador digital (`coach`):** el chat de partida (`/api/agent/:matchId/chat`), el chat PvE (`/api/pve/chat`), Player Coach (`/api/agent/players/:id/coach`), MCP `replay_ask`, los RPC integrados y las herramientas nativas de DSH (`dota2ai_replay_ask`, `dota2ai_player_coach`, `dota2ai_pve_coach`) aceptan el parámetro opcional `coach` con uno de los 6 héroes mentores (`axe`, `invoker`, `crystal_maiden`, `legion_commander`, `oracle`, `gyrocopter`) o `played_hero` (se adapta dinámicamente al héroe exacto que jugaste en esa partida entre los 128 héroes). Si se omite o recibe un valor no válido, vuelve de forma segura al prompt neutral predeterminado manteniendo intacta la verificación estricta de hechos (`verifyText` / `verifyMidwayReply` / `verifyPlayerDiagnosis`). Las preferencias de mentor y las órdenes fijadas para la próxima partida se guardan solo localmente (`dota2ai.heroCoach.v1`) y aparecen en el inicio, el panel personal y Player Coach.

**Manejo de fallos y diagnóstico:** la interfaz de revisión distingue los fallos transitorios de red o del proveedor (donde se mantiene el botón **Reintentar**) de los errores internos no reintentables (`internal_error`, donde se oculta **Reintentar** porque volver a intentarlo no resolverá un fallo local). En DeepSeek Harness, los errores internos registran diagnósticos redactados (sin secretos ni rutas del directorio personal) junto con métricas numéricas de latencia de llamadas LLM en los registros de DSH, y orientan a revisar los registros o actualizar `@qianhaoq/dsh-dota2ai`. `dota2ai_player_coach` admite hasta **240 s** para investigaciones multipaso entre partidas y modelos de razonamiento más lentos, mientras que `dota2ai_replay_review` propaga la cancelación de inmediato.

</details>

### 3. Servidor MCP (Claude Code, Claude Desktop, Codex, Gemini CLI, Cursor, VS Code)

Endpoint Streamable HTTP alojado en **`https://dota2.ai/mcp`** con **7 herramientas** (`replay_review`, `recent_matches`, `match_scoreboard`, `replay_ask`, `hero_matchup`, `wiki_lookup`, `mechanics_lookup`). Las herramientas de solo lectura y los análisis en caché siguen siendo accesibles entre orígenes; iniciar el análisis de replays, nuevos análisis o `replay_ask` rechaza cabeceras `Origin` de navegadores externos (se permiten clientes MCP no navegador, mismo origen y `localhost`):

| Cliente | Configuración |
| --- | --- |
| **Claude Code** | `claude mcp add --transport http dota2ai https://dota2.ai/mcp` |
| **Claude Desktop (Custom Connector)** | Abre **Settings → Connectors → Add custom connector** y pega `https://dota2.ai/mcp` |
| **Codex** | `codex mcp add dota2ai --url https://dota2.ai/mcp` |
| **Gemini CLI** | `gemini mcp add --transport http dota2ai https://dota2.ai/mcp` |
| **Cursor** | [Instalar en Cursor en 1 clic](https://cursor.com/en/install-mcp?name=dota2ai&config=eyJ1cmwiOiJodHRwczovL2RvdGEyLmFpL21jcCJ9) o añade `{"mcpServers":{"dota2ai":{"url":"https://dota2.ai/mcp"}}}` a `~/.cursor/mcp.json` |
| **VS Code** | `code --add-mcp '{"name":"dota2ai","type":"http","url":"https://dota2.ai/mcp"}'` |

<details>
<summary><b>Configuración local stdio para Claude Desktop (<code>packages/mcp</code>)</b></summary>

Tras clonar el repositorio y ejecutar `npm ci`, añade a `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "dota2ai": {
      "command": "node",
      "args": ["/abs/path/to/dota2.ai/packages/mcp/bin/dota2ai-mcp.js"]
    }
  }
}
```

</details>

¿No usas un cliente MCP? Apunta cualquier agente con acceso web a **[`https://dota2.ai/llms.txt`](https://dota2.ai/llms.txt)**.

Canal dedicado de Grok Bot: al configurar `GROK_CHANNEL_SECRET` (cabecera `X-Dota2ai-Channel-Secret` o `Authorization: Bearer <secret>`, nunca en la URL) y `GROK_CHANNEL_REVIEW_DAILY_MAX` / `GROK_CHANNEL_CHAT_DAILY_MAX`, el tráfico de Grok Bot sobre `/mcp` usa su propia cuota diaria en lugar de compartir el límite de 2/día por IP de salida (manteniendo los límites globales del sitio) y se contabiliza en el canal `grok` en `/stats`.

### 4. CLI (`packages/cli`) y HTTP API

La CLI se ejecuta directamente desde una copia del repositorio (aún no publicada en npm) y soporta `--lang en|zh|ru|es` y `--json` en todos los comandos, incluida una **Wiki offline de Dota 2 en `<5 ms`**:

```bash
git clone https://github.com/qianhaoq/dota2.ai.git && cd dota2.ai && npm ci

node packages/cli/bin/dota2ai.js recent <codigo-de-amigo-o-url> --lang es
node packages/cli/bin/dota2ai.js scoreboard 9091400302 --hero tidehunter --lang es
node packages/cli/bin/dota2ai.js ask 9091400302 --hero tidehunter "¿Por qué perdimos la pelea del 25:00?" --lang es
node packages/cli/bin/dota2ai.js matchup tidehunter ursa --rank legend --lang es
node packages/cli/bin/dota2ai.js prepare 9091400302 --dem /path/to/9091400302.dem
node packages/cli/bin/dota2ai.js wiki interact axe,bristleback --topics bkb,break --lang es --json
node packages/cli/bin/dota2ai.js trace
```

Consulta [`packages/cli`](packages/cli/README.md) para ver todas las opciones (`recent`, `scoreboard`, `ask`, `matchup`, `prepare`, `wiki`, `trace`) y [`https://dota2.ai/llms.txt`](https://dota2.ai/llms.txt) para los endpoints públicos HTTP JSON.

Para las comprobaciones en serie, `POST /api/agent/:matchId/review/guarded` utiliza los mismos parámetros y cuotas. Cada análisis nuevo exige verificar con el proveedor que queda margen sobre la reserva. Si falla la comprobación, detén la evaluación. Leer un análisis guardado no consume tokens.

---

## Autoalojamiento y desarrollo

Requiere **Node 20.10+**.

Tras ejecutar `npm run build && npm start`, Express sirve [robots.txt](https://dota2.ai/robots.txt) y un [mapa del sitio](https://dota2.ai/sitemap.xml) para las páginas de inicio, comunidad, parche, desarrolladores y estadísticas. Cada idioma tiene su propia URL canónica y enlaces a las demás versiones. El mapa excluye los perfiles de jugadores, las partidas y los hilos individuales.

```bash
npm ci
cp .env.example .env                     # Exporta las variables en tu shell; server.js no carga .env
npm run start:dev                        # Vite (:5173) + Express (:8080)
npm test                                 # Suite completa de Vitest
npm run build                            # Compilación de producción
```

```text
lib/agent/                        Agente de revisión: ciclo, 23 herramientas, verifyReview, pruebas, resumen grupal, chat
lib/data/                         Constantes por parche 7.40–7.42a, base de mecánicas KB, Wiki offline de Dota 2
lib/upstream/                     Clientes multifuente (OpenDota, STRATZ, Steam Web API, Steam GC, odota/parser)
packages/review-engine/src/trace  Constructor de traza columnar y primitivas de consulta
src/agent/, src/coach/, src/studio/, src/patch/, src/developers/, src/community/, src/stats/, src/user/  Interfaz MatchStudio, Copilot 0 s, rutas /patch, /developers, /community y /stats, póster PNG, multicuenta local
packages/dsh/, packages/mcp/      Plugin DeepSeek Harness y servidor MCP (Streamable HTTP / stdio)
packages/cli/                     CLI online/offline, consulta de wiki e inspector de trazas
server.js                         Servidor Express
```

Verificación previa a PR:

```bash
npx tsc --noEmit && npx tsc -p packages/review-engine/tsconfig.json --noEmit && node --check server.js && node scripts/kb-compile.mjs --check && npm run build && npm test
```

Documentación detallada: [`docs/AGENT_PIPELINE.md`](docs/AGENT_PIPELINE.md), [`docs/GAME_UNDERSTANDING.md`](docs/GAME_UNDERSTANDING.md), [`CONTRIBUTING.md`](CONTRIBUTING.md), [`AGENTS.md`](AGENTS.md).

---

## Agradecimientos

Nuestro agradecimiento sincero al ecosistema de datos abiertos y código abierto de Dota 2 que hace posible **dota2.ai**:

- **[OpenDota](https://www.opendota.com/)** (`odota/dotaconstants`, `odota/parser`) — metadatos de partidas, descubrimiento de replays, constantes y estadísticas profesionales.
- **[STRATZ](https://stratz.com/)** — enfrentamientos por rango, tiempos de objetos por posición y variaciones del meta entre parches.
- **[DOTA2 刀塔百科 (`wiki.dota2.com.cn`)](https://wiki.dota2.com.cn/)** — referencia autorizada de mecánicas e interacciones de Dota 2.
- **[Valve Corporation](https://www.dota2.com/) y [Perfect World](https://www.dota2.com.cn/)** — notas oficiales de parches, servidores `.dem` de replays y recursos CDN de Steam.
- **[Dotabuff Open Source](https://github.com/dotabuff)** (`manta`, `d2vpkr`) y **[SteamDatabase](https://steamdb.info/)** — análisis de archivos `.dem` de Source 2 y snapshots de scripts por parche.

---

## Código abierto, comentarios y contacto

- **Repositorio GitHub**: [https://github.com/qianhaoq/dota2.ai](https://github.com/qianhaoq/dota2.ai)
- **Errores y sugerencias**: [https://github.com/qianhaoq/dota2.ai/issues](https://github.com/qianhaoq/dota2.ai/issues)
- **X (novedades y mensajes)**: [https://x.com/kilocean](https://x.com/kilocean)
- **Correo**: [qianhao1229@gmail.com](mailto:qianhao1229@gmail.com)
- **Licencia**: [Apache-2.0](LICENSE) — libre para usar, modificar, autoalojar y crear obras derivadas, también con fines comerciales; conserva la licencia y el archivo [NOTICE](NOTICE). El contenido del juego de Valve y los demás datos de terceros indicados en `NOTICE` no están cubiertos por ella.

<sub>Proyecto hecho por fans, no afiliado ni respaldado por Valve Corporation ni Perfect World. Dota, Dota 2 y Steam son marcas registradas de Valve Corporation.</sub>
