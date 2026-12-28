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

**dota2.ai** es un coach de replays de Dota 2 nativo de IA (`v168`). En lugar de adivinar a partir del KDA final, descarga y analiza tu archivo **`.dem`** real de Valve / Perfect World, consulta **23 herramientas de consulta** junto con mecánicas exactas de habilidades y objetos del parche y **verifica en código cada marca de tiempo, número y referencia** antes de mostrarte **qué salió mal en ESTA partida y exactamente cómo jugar y armarte para ganar** — en **Español, English, 简体中文 y Русский**.

---

## Qué te muestra dota2.ai

[**Circo de la Locura · Rey Marioneta (N5)**](https://dota2.ai/pve?lang=es) está encima del buscador o de tu panel en la página de inicio, acompañado de una recomendación hacia la enciclopedia comunitaria [Miluan Tujian (`miluantujian.com`)](https://miluantujian.com/en/) para catálogos estáticos y plaza de builds. Filtra los 31 héroes por dificultad de aprendizaje y marca tus victorias en este dispositivo.

- **Ficha visual N5 por Agente (`25.790+` partidas N5, caché en servidor y adaptación en vivo).** Sin muros de texto: la vista principal de cada héroe (`/api/pve/guide`, `submit_pve_guide`) muestra una **ficha visual N5 legible en 10 segundos** redactada y verificada por el agente PvE: veredicto en una línea, tarjetas con iconos de recuerdos iniciales y trampas, **parrilla visual de 6 objetos finales con puntos de ranuras (2–8 ranuras) y etiquetas de mejoras por objeto** (Potencia de mejoras, Atributos, Carga extra Legendaria y prioridad de herramientas), iconos de habilidades Nv 1–6 y mejoras clave, más fichas del Intercambio y 3–4 reglas rápidas contra Cogliacci / Bis. Las fichas base se almacenan en caché por `(héroe, idioma, versión)`; marcar 3 recuerdos (con **alertas deterministas de antisinergias letales**) o ajustar puntos `40/80` / etapa reescribe toda la ficha. La telemetría bruta queda en un cajón desplegable abajo. El análisis de replays (`/pve?tab=review`) adopta una Intelligence UI nativa de IA más limpia: cabecera compacta en una línea y barra de ajustes plegable, a la izquierda tira compacta de 4 héroes, resumen unificado de métricas/6 objetos, barra de 6 pasos para el análisis `.dem` con avisos por motivo de fallo y línea temporal abierta de muertes, y a la derecha el héroe entrenador digital con diagnóstico reactivo, chips de acción prioritarios y envío directo con Enter (cuando cambian archivos de Valve, se muestra el inglés original o **valores en revisión**).
- **Centro «En partida» en 3 pestañas limpias.** Alterna sin desorden en [En partida](https://dota2.ai/pve?lang=es&tab=points) entre **Jefes y Cogliacci** (jefes de Actos I–II con cálculo de supervivencia por golpe, 8 esquemas de Cogliacci/Bis, 26+6 salas y 4 objetos defensivos), **NPC, herramientas y trampas** (4 herramientas de engarce con precios exactos, 4 mejoras de objeto con trampas 0%/+1, 15 NPC y 5 antisinergias letales) e **Intercambio y tienda** (planificador 0–146 puntos, calculadora de refrescos y reglas clave).
- **Copiloto IA PvE y auditoría en vivo de replays `.dem`.** Un **Copiloto IA PvE lateral fijo** (o pestaña completa en móvil/DSH) se sincroniza en vivo con tu héroe, puntos (`40/80`), modo solitario/grupo, punto de atasco y recuerdos marcados, respaldado por 15 herramientas verificadas sobre telemetría real N5, archivos de Valve, decisiones en partida, historial personal y auditoría `.dem` de jefes, muertes y equipo (p. ej. [análisis de Sniper](https://dota2.ai/pve?lang=es&tab=review&hero=sniper&match=9142103400)). [Novedades](https://dota2.ai/pve?lang=es&tab=updates) actualiza anuncios de Valve, vídeos y muestras bajo demanda. [Fuentes y actualización](docs/MIDWAY.md).
- **Empieza por tus propias partidas.** Introduce tu código de amigo de Steam en la [pestaña de análisis](https://dota2.ai/pve?lang=es&tab=review) y la página lista todas tus partidas del evento del registro público (héroe, resultado, duración, muertes). Los héroes que has jugado sin ganar todavía aparecen primero, llevan su cuenta en la lista de héroes y abren su última derrota en el análisis con un clic. El registro público no incluye la dificultad, así que una victoria de la lista nunca marca un N5 superado; el código se queda en tu dispositivo.
- **Mira qué gana en N5.** Bajo los dos inicios recomendados de un héroe, abre la [muestra N5](https://dota2.ai/pve?lang=es&hero=axe): cuántas partidas N5 empezaron con cada recuerdo inicial y cuántas se ganaron. Cada fila lleva su propio número de partidas y un porcentaje solo se marca si se aparta del total del héroe más de lo que explica el azar. El entrenador recibe la misma tabla y la cita con su tamaño de muestra; es una referencia, no una regla.
- **Mira qué héroes son difíciles para todos.** En «Mis partidas», cada héroe con el que has jugado sin ganar muestra su porcentaje general en N5 junto a tu propio recuento: la proporción de partidas N5 ganadas por equipos que lo llevaban. El entrenador recibe la misma tabla para una escuadra o para los 31 héroes, junto al nivel de ejecución de la guía, que mide la exigencia del héroe y no coincide con el porcentaje de victorias.
- **Quién te mató, con el nombre del juego.** En el análisis de una partida, el enemigo que te mató, lo que usó y lo que llevabas aparecen con el nombre que les da el juego (Hoplita, no `frog melee creep`), y las mecánicas de Cogliacci y jefes autómatas sin texto en el cliente usan los títulos localizados de las fichas y encuentros (p. ej., Filas de ruedas, Pelotas y aturdimiento): en tu idioma si existe traducción y en inglés si no; solo las claves desconocidas se muestran tal cual.
- **Pregunta por qué no ganas con un héroe.** Con un código de amigo de Steam en «Mis partidas», el entrenador puede leer tu propio historial: cuántas partidas has jugado y ganado con cada héroe, con cuáles aún no has ganado y cómo fueron tus últimas partidas con un héroe. De una partida cuya repetición ya está analizada sabe además la dificultad, a qué jefes llegaste, cuáles cayeron y cuántas veces moriste dentro y fuera de los combates contra jefes. «Preguntar al entrenador por qué», junto a un héroe con el que no has ganado, lo pregunta con un clic. El registro público no incluye la dificultad, así que una victoria ahí no cuenta como N5; el entrenador recibe héroes, resultados y recuentos, nunca tu cuenta ni el ID de una partida.
- **Pregunta qué héroe intentar ahora.** Cuando marcas héroes en la lista «Desafío de todos los héroes» (N5) de la parte superior de la página, el entrenador sabe cuáles están marcados y cuáles faltan: junto a cada héroe pendiente aparece su porcentaje general en N5 y, si has introducido tu código de amigo, tu propio recuento con él. El registro público no distingue una victoria en N5 de una en una dificultad menor, así que solo esta lista dice por dónde vas. «¿Qué héroe sigue?» lo pregunta con un clic. Las marcas son tuyas y se quedan en tu dispositivo; el entrenador las trata como tales, y un héroe sin marcar es solo eso.

Diseñado para cómo los jugadores de Dota 2 revisan de verdad una derrota o una partida cerrada — interfaz minimalista **Daylight Paper** clara por defecto (al estilo Muse / Grok Bot, con **cambio en 1 clic entre modo claro y oscuro Obsidian Forge** en la barra superior), **iluminación OKLCH para los 128 héroes** e íconos reales de héroes, objetos y habilidades de Valve en toda la página:

- **Héroe Entrenador Digital 2.5D de Dota 2 y Teatro Interactivo de Repetición**: elige entre **6 héroes mentores** (`Axe`, `Invoker`, `Crystal Maiden`, `Legion Commander`, `Oracle`, `Gyrocopter`) o cambia en 1 clic a **`played_hero`** (el héroe exacto que jugaste entre los 128 héroes). Cada análisis abre con un **teatro interactivo de 3–5 escenas** con iluminación OKLCH por estado de ánimo, lectura de voz opcional en el navegador, saltos en 1 clic al minimapa, preguntas rápidas en vivo, narración de herramientas en `/r/:matchId` y `/pve`, y fijado local de la orden para la próxima partida.
- **Inicio enfocado, Foro de la comunidad y Monitor de uso**: portada ligera (`/`) con demo táctica 2D sin red y tarjetas de conexión rápida **MCP / CLI / DeepSeek Harness**, rutas dedicadas `/patch`, `/developers`, `/community` (foro anónimo sin registro con enlaces a IDs de partida y héroes) y `/stats` (panel público sin PII con visitas, usos, usuarios únicos y DAU en Web, BYOK, DSH, MCP remoto/local, CLI y API HTTP), **Copilot en vivo desde el segundo 0** y **selector de los 10 héroes en 1 clic**.
- **Veredicto adaptativo, revelación progresiva y guía accionable (`v166`)**: veredicto con ajuste tipográfico para conclusiones largas y saltos clicables al minuto exacto, recorte 3D y tus 6 objetos finales con minuto de compra; **guía accionable** en cuadrícula horizontal de ancho completo (`Cuándo` / `Qué hacer` + íconos de objetos a la vista y explicación `Por qué funciona` plegable), aciertos compactos y tarjeta horizontal de 3 fases `tempo_check` con pruebas secundarias plegables, línea causal `story` en panel plegable de ancho completo (abierto por defecto si falta `tempo_check`) y **escenario táctico 2D de 2 columnas** con consulta por clic.
- **Punto de inflexión, panel de 3 pestañas y señales Trace v5/v6**: **curva de oro**, **barra de peleas**, pestañas **Plan 5v5 / 10 jugadores y referencias / Mapa táctico 1 Hz** y telemetría Trace v5/v6 (ranuras 16/17 de artefactos y encantamientos neutrales, modificadores incondicionales de Break/Anti-Heal/Save 7.40–7.42a, causalidad de Smoke, daño/Fragmento del Tormentador, TPs interrumpidos y `exposed_to_enemy` estrictamente cuando `extractor.visibility_verified === true`).
- **Player Coach entre partidas sin PII, Resumen grupal SSE v4 y póster PNG**: diagnostica hasta 30 partidas PvP estándar con separación por rol (Core 1–3 vs Support 4–5) y plan para ganar (`dota2.ai/player-review@2`) con traspaso sin `accountId` en la URL hacia `/r/:matchId`; **Resumen grupal agéntico por SSE v4** (`.dem` completo y modo degradado OpenDota), asesor de parche y exportación de **póster PNG `1200×900`**.
- En `/community`, al reintentar la misma publicación, respuesta o voto tras un fallo, se conserva el identificador de la operación. Si `/stats` no puede leer el periodo seleccionado, muestra un error y permite volver a intentarlo con **Actualizar**. Su embudo de análisis cuenta navegadores distintos en cada paso (una estimación con los mismos bocetos sin datos personales que los usuarios diarios) junto al número de eventos, e incluye dos pasos más: rechazado por un límite o por el cupo diario, y volvió otro día. Un día registrado antes de llevar esta cuenta solo muestra eventos: no se sabe cuántos navegadores hubo, y no se muestra como cero. Los dos pasos nuevos y la página del evento (`/pve`) tampoco se muestran, en lugar de aparecer como cero, hasta que se haya registrado un día completo.

---

## Una partida real: de `.dem` al veredicto

Todo lo siguiente sale directamente de una partida real incluida en este repositorio — **[Partida `#9100904020` (Beastmaster · Parche 7.42 · 42:31)](https://dota2.ai/r/9100904020?lang=es&hero=beastmaster)** — calculado directamente desde su traza `.dem`:

- **Lo que el KDA oculta**: **16 de 16 peleas en equipo asistidas**, ventaja de **+3,565 de oro al 25:00**, un Primal Roar decisivo a través de BKB sobre Phantom Assassin al **27:27** (`3.4 s` de aturdimiento → baja al **27:38**) y una pelea limpia de **1 por 3 al 33:23**. Aun así, Dire perdió al **42:31**.
- **Lo que demostraron las herramientas del replay** (`immunity_windows` en la pelea clave de `30:26–30:48`):

```json
{
  "ref": "immune:phantom_assassin:3:beastmaster-primal_roar",
  "hero": "phantom_assassin",
  "modifier": "black_king_bar_immune",
  "clock": "30:34",
  "seconds": 7,
  "watched": {
    "state": "on_cooldown",
    "cooldown_left": 66,
    "last_cast": { "clock": "30:25", "target": "necrolyte", "seconds_before": 9.1 },
    "distance": 914
  }
}
```

- **Al `30:34`**, PA activó una **Black King Bar de 7 segundos** a `914` unidades e infligió **8,524 de daño a héroes** mientras el único aturdimiento de Dire que atraviesa BKB tenía **66 s** de enfriamiento (gastado en Necrophos `9.1 s` antes, al `30:25`).
- **Al `36:05`** (`death:beastmaster:9`), Beastmaster murió con **2,915 HP** y Primal Roar listo sin usar (3 muertes en total con Roar disponible; solo **4 de 10** Roars impactaron a PA).
- **De `19:00–29:00`** (`window:beastmaster:2`), Dire convirtió solo **1 de 6** peleas ganadas (`22:57`) en una estructura dentro de los 120 segundos y terminó sin Blink Dagger ni Black King Bar.

> [!TIP]
> **Prueba esta misma demo en local en 10 segundos — sin claves API y sin red:**
> ```bash
> git clone https://github.com/qianhaoq/dota2.ai.git && cd dota2.ai
> npm ci && npm run build && npm run preview:mock
> # Abre http://localhost:4180/r/9100904020?lang=es&hero=beastmaster
> ```
> O ábrela en vivo en **[dota2.ai/r/9100904020?lang=es&hero=beastmaster](https://dota2.ai/r/9100904020?lang=es&hero=beastmaster)** (y compara **[Partida `#9091400302` Tidehunter](https://dota2.ai/r/9091400302?lang=es&hero=tidehunter)**).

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
| **[2. Web (`dota2.ai`)](https://dota2.ai/?lang=es)** | Revisión instantánea en navegador y póster PNG | Pegar ID de partida, enlace o código de amigo | Ninguna (o tu clave BYOK: DeepSeek / OpenRouter / SiliconFlow / GLM / Kimi / Qwen) | 2 análisis gratis/día alojados; **ilimitado** con tu propia clave |
| **[3. Servidor MCP (`dota2.ai/mcp`)](#3-servidor-mcp-claude-code-claude-desktop-codex-gemini-cli-cursor-vs-code)** | Asistentes de IA, IDEs y Grok Bot | 1 comando o instalación en 1 clic | Ninguna | Misma cuota diaria alojada |
| **[4. CLI (`packages/cli`) y HTTP API](#4-cli-packagescli-y-http-api)** | Scripts, pipelines y Wiki offline de Dota 2 (`<5 ms`) | Clonar repo + `npm ci` | Ninguna | Límite por cliente |

### 1. Web (`https://dota2.ai`)

Abre **[https://dota2.ai/?lang=es](https://dota2.ai/?lang=es)** y pega cualquier ID de partida de Dota 2, enlace de OpenDota / Dotabuff / STRATZ o código de amigo de Steam. Elige tu héroe, explora MatchStudio en 3 pestañas con Copilot desde el segundo 0 o guarda un póster de batalla PNG oscuro de `1200×900`.

### 2. DeepSeek Harness Desktop (`@qianhaoq/dsh-dota2ai`)

Ejecuta la interfaz completa integrada de `dota2.ai` y **11 herramientas locales de DSH** dentro de **[DeepSeek Harness](https://www.deepseek.com/harness/)** usando tu propia clave de API de DeepSeek — **sin terminal, sin colas, sin límite diario y con caché local privado (`$DSH_HOME/dota2ai`)**:

1. **Descarga y abre [DeepSeek Harness](https://www.deepseek.com/harness/)** (macOS / Windows) e inicia sesión o añade tu **DeepSeek API Key**.
2. **Pega este mensaje** en cualquier chat (instala automáticamente `@qianhaoq/dsh-dota2ai` desde npm / npmmirror):
   ```text
   Instala el plugin de coach de replays de Dota 2 @qianhaoq/dsh-dota2ai de dota2.ai en mi perfil activo de escritorio y luego dime cómo abrir dota2.ai en la barra lateral izquierda.
   ```
3. **Haz clic en `dota2.ai` en la barra lateral izquierda** para abrir la interfaz completa — o pregunta en el chat: *«Revisa mi partida de Dota 2 9100904020 — jugué Beastmaster.»* Las tarjetas del chat muestran vistas previas localizadas de la base de mecánicas (con insignias de parche y conflictos), veredictos de Player Coach (`#player-coach`) y enlaces directos a `/patch` y `/r/:matchId`.

<details>
<summary><b>Instalación en Linux / terminal (<code>dsh web</code>) y las 11 herramientas locales de DSH</b></summary>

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
