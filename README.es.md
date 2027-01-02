<div align="center">

[English](README.md) · [简体中文](README.zh-CN.md) · [Русский](README.ru.md) · **Español**

<h1>dota2.ai · Entrenador de repeticiones de Dota 2</h1>

**Ya cayó la torre. ¿Te giras para pelear o cubres al último compañero?**

[**Analizar mi partida**](https://dota2.ai/?lang=es) · [**Ver la lección ilustrada en chino**](https://dota2.ai/ink-replay.html) · [Repetición en español](https://dota2.ai/r/9100904020?hero=beastmaster&lang=es)

<a href="https://dota2.ai/ink-replay.html"><img src="public/ink/sven.webp" width="21%" alt="Sven"> <img src="public/ink/beastmaster.webp" width="21%" alt="Beastmaster"> <img src="public/ink/phantom_assassin.webp" width="21%" alt="Phantom Assassin"></a>

Pega el ID de la partida para entender por qué ganaste o perdiste. Vuelve al momento decisivo y comprueba las líneas, las posiciones de tus aliados y las habilidades disponibles. ¿Qué salió bien y qué otra jugada tenías?

</div>

| Acceso | Qué puedes hacer |
| --- | --- |
| [**Empezar gratis**](https://dota2.ai/?lang=es) | Abre la web sin clave. Los análisis y las preguntas tienen cupos diarios independientes. |
| [**Usar mi clave de API**](https://dota2.ai/?lang=es#byok) | Elige proveedor y modelo. Se aplican los precios y límites del proveedor. |
| [**MCP**](https://dota2.ai/developers?lang=es#ways-mcp) | Conecta tu asistente a `https://dota2.ai/mcp` para analizar partidas o preguntar por una jugada. Se aplican los límites del sitio. |
| [**Business · equipos y productos**](https://dota2.ai/developers?lang=es#business) | Crea una página de resultados con [HTTP](https://dota2.ai/developers?lang=es#ways-http) o un bot de equipo con MCP. Ambos ejemplos leen el marcador sin iniciar un análisis con IA. |

[Primeros pasos](#start) · [Dos rugidos](#play) · [Pruebas y privacidad](#evidence) · [Opciones de acceso](#ways) · [Desarrollo local](#dev) · [Contribuir](#contribute)

<a id="qué-te-muestra-dota2ai"></a>
<a id="start"></a>

## Repasa la partida con el entrenador

1. Pulsa `/` en [Inicio](https://dota2.ai/?lang=es) y escribe `9100904020 Jugué con Beastmaster, ¿por qué irnos después de la torre?` También puedes pegar un enlace de OpenDota, Dotabuff o STRATZ. Si tu pregunta depende de tu héroe, indícalo o elígelo en la lista. Mencionar a PA como objetivo no la selecciona. Basta con el ID. Si vinculaste tu cuenta, se da prioridad a tu héroe. En otro caso, la etiqueta de la cámara indica la perspectiva.
2. **Lee el plan de partida.** Recorre por separado los aciertos y los ajustes. Despliega el comentario original o pulsa la hora de una acción. El entrenador puede empezar por la pelea decisiva. Las notas bajo la línea de tiempo siguen el orden de la partida.
3. **Comprueba el consejo.** Pulsa «Ver la jugada» para ir a la repetición. Abre «Registro de partida» para revisar los eventos. Compara la vida y la distancia entre dos héroes segundo a segundo. Recorre los datos disponibles de oro, experiencia, bajas y muertes en la gráfica. Abre la galería de retratos o elige a cualquiera de los diez héroes para ver sus definitivas, bajas y muertes.

Un análisis nuevo con DeepSeek 4.1 Flash suele tardar **2–3 minutos**. La descarga y el procesamiento llevan unos 45–60 segundos y el análisis otros 60–90. Si ya hay un análisis verificado de la versión actual en otro idioma, la web puede traducirlo y volver a comprobarlo.

**Introduce el ID de tu partida y elige «Analizar las jugadas».** Cada capítulo se crea a partir de las referencias del análisis a tu repetición. Detén la acción, selecciona un héroe y comprueba vida, maná, distancia y recarga de la definitiva. Descubre qué pasó, qué alternativas propone el coach y qué objetivos cayeron después. Compara dos usos del mismo hechizo o abre el instante exacto. Las diferencias por minuto incluyen todo el mapa. La repetición muestra incluso a héroes ocultos por la niebla.

Si hay repetición pero falta la valoración, «Ver los momentos» muestra los eventos en orden. El marcador por sí solo no permite reconstruir posiciones ni recargas. Cambiar de héroe no inicia un análisis de pago.

<a id="una-partida-real-de-dem-al-veredicto"></a>
<a id="play"></a>

## ¿Cuándo se puede aprovechar el rugido?

[**Ver la lección ilustrada en chino**](https://dota2.ai/ink-replay.html) · La lección ilustrada reúne ocho jugadas de la partida **9100904020**. Compara dos rugidos, dos rutas tras derribar una torre o dos formas de cerrar una pelea. Elige antes de conocer el resultado o abre la explicación directamente. El contenido editorial está en chino y no consume cuota de IA.

Compara las dos composiciones. ¿Cómo puede ganar cada equipo? ¿Qué rival puede frustrar tu plan? Abre cada instante y pausa antes de leer el resto de la fila. La repetición confirma el orden de los hechos. La última columna propone una opción.

| Pausa | Qué cambia | Qué le dirías al equipo |
| --- | --- | --- |
| [**25:06**](https://dota2.ai/r/9100904020?hero=beastmaster&lang=es&t=1506) | Cayó la segunda torre enemiga de arriba. Sven está abajo y la ulti de Sky sigue en recarga. | «Nos vamos. Guardo el rugido para cubrir a Undying». Tras frenar al que lo persigue, aún puedes retirarte. |
| [**27:21**](https://dota2.ai/r/9100904020?hero=beastmaster&lang=es&t=1641) | Sven inicia el TP. A las 27:27 el rugido aturde a PA con la BKB activa. Sky hace daño, pero muere antes del primer golpe de Sven a PA. | «Sven, ¿llegas con la Daga al terminar el TP?». Pregunta antes de entrar. Esperarlo para matar juntos a PA también pone en riesgo a Sky. |
| [**33:26**](https://dota2.ai/r/9100904020?hero=beastmaster&lang=es&t=2006) | Al defender la base, Sky tiene la ulti. A las 33:27 Beastmaster ruge a Axe. Sky acierta con su definitiva y lo mata. | «Rugido a Axe. Sky, sigue con la ulti. ¿Quién cubre a Sky si salta PA?» |

**Ahora te toca.** En [39:10](https://dota2.ai/r/9100904020?hero=beastmaster&lang=es&t=2350) Sky sigue muerto y la BKB de Sven está en recarga. ¿Volverías a rugir a Axe? Nombra a un aliado que pueda aprovecharlo y una señal que te haría retroceder.

[¿Por qué saltó PA sobre Sky?](https://dota2.ai/r/9100904020?hero=beastmaster&t=1832.9&film=phantom_assassin&lang=es) Cambia entre las cámaras de Beastmaster y PA en el mismo segundo. El ejemplo incluye seis jugadas comentadas por separado y once vídeos del cliente sin sonido. En otras partidas se muestra vídeo cuando existe una grabación autorizada. El mapa y el 3D usan datos del replay. Cambiar de cámara no gasta cuota. La grabación de espectador no demuestra quién podía ver a quién.

**Empieza por los diez héroes.** Bajo una frase del entrenador verás los objetos finales de ambos equipos. El daño infligido y el recibido usan la misma escala. Despliega un héroe para ver el orden de habilidades, la economía, las compras y usos de objetos de apoyo y la ubicación de los guardianes. Las notas verificadas enlazan con la acción del jugador. Consultar la tabla y cambiar la cámara no inicia otro análisis. Abre «Habilidades» de un héroe y elige una. Cada marca representa un lanzamiento registrado. Pulsa la hora para seguir al héroe. El resumen de recargas permite revisar cada muerte y comprobar el maná y los efectos de control.

**¿Qué comprar contra Ursa?** En [la repetición de Tidehunter](https://dota2.ai/r/9091400302?hero=tidehunter&lang=es), compara el Cetro Fantasmal para protegerte, Eul para disipar Overpower y la Alabarda Celestial para desarmar al rival. Los datos corresponden al parche de la partida. Selecciona un momento para ver el uso y la recarga. Adelantar una compra no garantiza sobrevivir. Abre la comparación de precios y elige un momento de entrega para ver tu inventario. El precio total de un objeto no indica cuánto oro tenías disponible. En [otra partida del parche 7.42a](https://dota2.ai/study?hero=tidehunter&match=9184713200&lang=es&item=heavens_halberd&vs=ursa&at=37%3A36.0&edition=s1-f42d571d089623bbf28d), Tidehunter usa la Alabarda cinco veces contra Ursa. Pausa en 37:36. ¿Quién recibió el golpe de la Hoja Abisal y cuánto tardó Ursa en usar Enfurecer tras el desarme?

**¿Quién usó la Hoja Abisal?** Abre los últimos cinco segundos bajo un objeto y elige una muerte. A los 40:05.2 la usó Ursa contra Tidehunter. A los 45:19.2 fue Dawnbreaker. Selecciona una fila y avanza en 3D acción por acción. Si dos registros tienen la misma hora, se desconoce el orden. Al cambiar de objeto defensivo, se cierran la tabla de precios y la secuencia de muerte anteriores.

Si alcanzas el límite de consultas, espera a que termine la cuenta atrás y pulsa «Reintentar». Se carga el registro o el ejemplo de rango alto sin perder el momento elegido ni gastar otro análisis de IA.

Abre los [estudios de héroes](https://dota2.ai/study?hero=tidehunter&lang=es) al desplegar cualquier fila del marcador. Elige un rival de línea, compara dos partidas del mismo rol o detén la escena antes de la decisión. La edición 7.42a incluye tres análisis detallados para cada uno de los 128 héroes. Las posiciones se registran cada segundo alrededor de los momentos citados. Los controles y los gráficos están en español. Puedes desplegar las notas originales en chino.

Abre **Línea y rotaciones de esta partida** incluso si la biblioteca no incluye ese parche. Elige un minuto para comparar las fuentes de oro de ambos grupos. Los ingresos personales se desglosan en intervalos de cinco minutos. Pulsa una barra de vida anterior a la muerte o una habilidad para seguir al lanzador. Para Meepo y Arc Warden, este panel solo muestra los ingresos del jugador.

<a id="evidence"></a>

## Pruebas y privacidad

**Comprueba el reloj.** El primer golpe, las posiciones de los participantes y la primera muerte pueden caer en minutos distintos. Iniciar un TP no confirma la llegada. Un hechizo puede fallar y un objeto con cargas puede estar en recarga. Contrasta el consejo con lo que ocurría cuando tocaba decidir.

El mapa táctico y la reconstrucción 3D comparten el reloj. El mapa completo usa muestras cada segundo. Si la repetición contiene más datos, la escena carga tramos de 30 segundos con unas cuatro muestras por segundo. Pausa antes de la acción, observa el lanzamiento y revisa el desenlace. Los objetos cambian con el reloj. En repeticiones antiguas puede faltar la posición de los objetos. Los lanzamientos y efectos siguen el registro de combate. La vista global no permite saber qué veías. La web solo genera clips del cliente si hay una grabación autorizada, anonimizada y sincronizada con la partida. En 3D, selecciona un lanzamiento para encuadrar al héroe y a su objetivo. Elige un héroe para seguirlo o probar un [GLB local autorizado](docs/REPLAY_DESK.md#local-models) en esta pestaña.

La ruta y el mapa de calor terminan cuando cae el Ancestro. Si la grabación no recoge ese momento, ambos terminan en la última muestra. Al cambiar de pestaña en el mismo análisis, el mapa conserva el héroe, el modo de vista y el intervalo de tiempo que aplicaste.

Abre «Análisis y pruebas» para ver composiciones, gráfica de oro, peleas y marcador. El enlace guarda la partida, el héroe, el idioma, la hora y el evento elegido aunque haya dos lanzamientos simultáneos. Tu pregunta queda fuera del enlace. Cada visita empieza una conversación nueva.

**¿Qué se queda en el dispositivo?** El navegador guarda las cuentas vinculadas, los recordatorios y los análisis recientes. El servidor puede almacenar en caché la partida procesada y el análisis público por héroe. No guarda el historial de Steam, la memoria personal entre partidas ni tu clave de API. Con BYOK la clave viaja en una cabecera HTTPS. Se borra al cerrar la pestaña salvo que decidas recordarla en el navegador.Los análisis que generes con tu clave se guardan en caché solo en este navegador.

**Si falla una consulta al entrenador o al asesor del parche**, comprueba a qué cuenta se refiere el aviso. Si el sitio se quedó sin saldo, puedes esperar o usar tu propio modelo. Si se agotó tu saldo, recarga la cuenta o cambia de modelo. Si se agota el tiempo de espera o se alcanza el límite de solicitudes, espera un momento y vuelve a intentarlo desde la última pregunta.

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

<details>
<summary><b>Cómo comprobar habilidades, distancias y oro</b></summary>

Pulsa la caída de una torre o la primera muerte para abrir el evento. Elige un héroe en el mapa para medir la distancia en ese segundo. El registro de la torre incluye las mismas medidas. La diferencia de oro indica el minuto de la muestra y se expresa desde tu lado. Fíjate en si la distancia se mide desde tu héroe o desde el centro de la pelea. Si se confirman el minuto y la cantidad de la mayor ventaja de oro de un tramo, la reproducción puede abrir ese instante. El enlace al registro lleva al inicio del tramo.

«Registro de partida» separa lanzamientos y efectos. Si se conocen el origen y la duración de un aturdimiento, compara el daño de los segundos completos con el primer impacto posterior. Los segundos parciales van aparte. Selecciona una definitiva dirigida al rival para consultar sus últimos objetos y hechizos. Compara el maná restante con el coste del siguiente hechizo. Las capturas de estado ajustan las etiquetas de control dentro de la celda de acción y mantienen fija la columna de héroes al desplazar hacia nivel, vida y enfriamientos.

En la [partida de Beastmaster](https://dota2.ai/r/9100904020?hero=beastmaster&lang=es&t=1832.9&film=phantom_assassin), elige un héroe en **Cómo jugar con cada héroe**. Pulsa una decisión para detenerte en ese instante del vídeo del héroe o del mapa. Cambiar de personaje no inicia otro análisis. La lección se identifica como editorial. Las demás partidas muestran los roles y duelos que indique el entrenador.

[**41:55**](https://dota2.ai/r/9100904020?hero=beastmaster&lang=es&t=2515) Compara el salto y el aturdimiento. Una posición por segundo no basta para calcular en qué fotograma podías lanzar el rugido.

</details>

<details>
<summary><b>¿La repetición tarda, ha caducado o se agotó la cuota?</b></summary>

**¿Tarda el resumen de la partida?** Si la repetición ya está procesada, abre un enlace con tu héroe y empieza a verla. Si mueves la barra de tiempo o cambias a 3D, conservarás tu vista cuando llegue el análisis. Si hay demasiadas solicitudes, **Cargar repetición** conserva el momento compartido y no gasta créditos de IA. Al terminar la cuenta atrás solo se habilita el botón.

Si el entrenador gratuito está en pausa, puedes seguir viendo la repetición. Una lección destacada se abre en el momento de la decisión. En otras partidas puedes ver una pelea desde el primer contacto hasta la última muerte de la secuencia o saltar a un solo hechizo. Las muertes agrupadas por tiempo pueden ocurrir en líneas distintas.

**¿Agotaste los análisis gratuitos?** En una repetición cargada, elige una definitiva, muerte, baja, estructura o caída de Roshan para ver los cinco segundos anteriores y posteriores. Las preguntas tienen un cupo aparte. Si lo agotas, puedes reproducir el momento desde la pregunta o saltar a un evento cercano. Si el registro indica un aturdimiento o inmunidad a efectos negativos en ese mismo instante, también lo verás. El lanzamiento por sí solo no confirma un impacto. El reintento conserva el héroe y el instante originales. La hora de reintento es local. Nada se reenvía automáticamente.

Abre el enlace a la acción y pulsa **Ver la jugada** para ver hasta cinco segundos antes, sin generar un análisis. Al cambiar de idioma, la jugada queda en pausa en el mismo punto si la acción sigue disponible.

Si caducó la repetición, puedes elegir un análisis con datos procesados de OpenDota. El marcador final por sí solo no permite determinar tu recorrido, si podías lanzar una habilidad ni cuándo debías dejar la línea.

</details>

## Otras formas de analizar partidas

### Empezar por un jugador

Usa **Código de amigo** para consultar partidas públicas. Pregunta «¿Suelo entrar demasiado pronto?» y el entrenador podrá elegir partidas estándar pertinentes. Puede intentar recuperar hasta dos repeticiones que falten por pregunta e indicar las lagunas. Consultar un perfil no vincula la cuenta.

### Análisis PvE

Pega el ID de una partida de Midway of Madness o abre el [análisis PvE](https://dota2.ai/pve?lang=es&tab=review). Elige un jefe o una muerte. Si hay datos, verás equipo, engarces, fuentes de daño directo y objetos defensivos. La comparación entre peleas usa tu propio daño directo a cada jefe. El registro de bajas no identifica por sí solo la habilidad letal. Los datos pendientes aparecen como «valores en revisión».

[Parche](https://dota2.ai/patch?lang=es) muestra cambios de héroes y objetos. En [Comunidad](https://dota2.ai/community?lang=es) se comentan las jugadas. El menú Más lleva a la guía de integración y las estadísticas. Hay modos claro y oscuro en español, inglés, chino y ruso.

<a id="ways"></a>

## Cuatro formas de usar dota2.ai

[Web](#web) · [DeepSeek Harness](#dsh) · [MCP](#mcp) · [CLI / HTTP](#cli) · [Business](https://dota2.ai/developers?lang=es#business)

<a id="web"></a>

### 1. Web (`https://dota2.ai`)

Abre la [web](https://dota2.ai/?lang=es) o [conecta tu modelo](https://dota2.ai/?lang=es#byok). Comparte un momento por enlace o exporta un póster PNG desde el informe completo. Se admiten DeepSeek, OpenRouter, SiliconFlow, Zhipu GLM, Moonshot Kimi y Alibaba Qwen.

<a id="dsh"></a>

### 2. DeepSeek Harness Desktop (`@qianhaoq/dsh-dota2ai`)

[DeepSeek Harness](https://www.deepseek.com/harness/) incluye el entrenador, grabaciones de Steam y caché local en `$DSH_HOME/dota2ai`. No usa la cola ni el cupo diario del sitio. Se aplican las condiciones de tu proveedor.

**Actualiza desde DSH.** Si instalaste el plugin desde npm, actualiza la lista de plugins, abre **dota2.ai** y confirma la actualización cuando aparezca una versión compatible. Si usaste un archivo local o el código fuente, instala una vez el paquete de npm en el mismo perfil siguiendo los pasos de abajo.

**Al cambiar de sesión en DSH**, vuelve a abrir **dota2.ai** en la barra lateral para recuperar la partida, el héroe y el instante de la repetición. El panel consulta el estado del análisis en curso. El borrador permanece en memoria hasta que recargues el complemento o cambies de cuenta. Las tarjetas del chat abren su propio destino.

1. **Descarga y abre [DeepSeek Harness](https://www.deepseek.com/harness/)** (macOS / Windows) e inicia sesión o añade tu **DeepSeek API Key**.
2. **Envía este mensaje en cualquier chat** para instalar o actualizar el plugin desde npm o npmmirror.
   ```text
   Instala o actualiza el plugin de análisis de Dota 2 a la versión @qianhaoq/dsh-dota2ai@0.2.340 en mi perfil de escritorio activo y dime cómo abrir dota2.ai en la barra lateral izquierda (usa lang: 'es' en los análisis).
   ```
3. **Haz clic en `dota2.ai` en la barra lateral izquierda** para abrir la interfaz completa — o pregunta en el chat: *«Revisa mi partida de Dota 2 9100904020 — jugué Beastmaster.»* Las tarjetas del chat muestran vistas previas localizadas de la base de mecánicas (con insignias de parche y conflictos), veredictos de Player Coach (`#player-coach`) y enlaces directos a `/patch` y `/r/:matchId`.

**¿Grabaste la partida con Steam?** Introduce el ID en el [panel local de DSH](packages/dsh/README.md#steam-game-recording). El entrenador elige las jugadas a partir de la repetición. Al iniciar el recorrido, la grabación de tu pantalla se detiene en cada decisión clave. Los tramos sin vídeo se muestran en el mapa táctico. La grabación se queda en tu dispositivo, fuera del modelo y de los enlaces compartidos. Pulsa Esc o arrastra la barra de tiempo para tomar el control.

<details>
<summary><b>Instalación y actualización desde la terminal (incluido Linux)</b></summary>

Los comandos siguientes requieren **Node 24.x a partir de 24.22.3 o Node ≥ 26.13.1**. El complemento admite DSH 0.2.x desde `0.2.1-rc.3`, 0.3.x desde `0.3.0-rc.1` y 0.4.x desde `0.4.0-rc.1`.

```sh
npm install -g pnpm @deepseek-ai/dsh@0.4.0-rc.2
dsh plugin --profile web add @qianhaoq/dsh-dota2ai@0.2.340
dsh web
```

Introduce la clave en el cuadro de DSH y elige el modelo.

**Actualizar solo el plugin.** Fijar la versión evita que pnpm elija una anterior por el tiempo mínimo desde la publicación. [Consulta el comando actual en la web](https://dota2.ai/developers?lang=es#ways-dsh).

```sh
dsh plugin --profile web add @qianhaoq/dsh-dota2ai@0.2.340
```

</details>

<details>
<summary><b>Opciones, herramientas locales y diagnóstico</b></summary>

Caché local compartida `$DSH_HOME/dota2ai` con 12 herramientas ([`packages/dsh`](packages/dsh/README.md)): `dota2ai_replay_review`, `dota2ai_recent_matches`, `dota2ai_match_scoreboard`, `dota2ai_replay_ask`, `dota2ai_hero_matchup`, `dota2ai_wiki_lookup`, `dota2ai_mechanics_lookup`, `dota2ai_player_history`, `dota2ai_player_trends`, `dota2ai_player_coach` (diagnóstico del jugador y rachas de derrotas en hasta 30 partidas PvP estándar), `dota2ai_patch_advisor` y `dota2ai_pve_coach` (entrenador PvE 0→1 de Circo de la Locura N5 y revisor de replays `.dem` en vivo). La interfaz integrada de DSH comparte paridad de streaming SSE con la web en chat del partido, resumen grupal (`/api/agent/:id/team-audit/stream`), pasos en vivo de Player Coach (`/api/agent/players/:id/coach`), asesor de parche (`/api/patch/chat` con `turn_manifest`) y entrenador PvE (`/api/pve/chat`).

**Opción de héroe entrenador digital (`coach`):** el chat de partida (`/api/agent/:matchId/chat`), el chat PvE (`/api/pve/chat`), Player Coach (`/api/agent/players/:id/coach`), MCP `replay_ask`, los RPC integrados y las herramientas nativas de DSH (`dota2ai_replay_ask`, `dota2ai_player_coach`, `dota2ai_pve_coach`) aceptan el parámetro opcional `coach` con uno de los 6 héroes mentores (`axe`, `invoker`, `crystal_maiden`, `legion_commander`, `oracle`, `gyrocopter`) o `played_hero` (se adapta dinámicamente al héroe exacto que jugaste en esa partida entre los 128 héroes). Si se omite o recibe un valor no válido, vuelve de forma segura al prompt neutral predeterminado manteniendo intacta la verificación estricta de hechos (`verifyText` / `verifyMidwayReply` / `verifyPlayerDiagnosis`). Las preferencias del entrenador y las jugadas guardadas se quedan en este dispositivo (`dota2ai.heroCoach.v1`). Guarda un momento desde las pruebas y vuelve a ese segundo desde el inicio.

**Manejo de fallos y diagnóstico:** la interfaz de revisión distingue los fallos transitorios de red o del proveedor (donde se mantiene el botón **Reintentar**) de los errores internos no reintentables (`internal_error`, donde se oculta **Reintentar** porque volver a intentarlo no resolverá un fallo local). En DeepSeek Harness, los errores internos registran diagnósticos redactados (sin secretos ni rutas del directorio personal) junto con métricas numéricas de latencia de llamadas LLM en los registros de DSH, y orientan a revisar los registros o actualizar `@qianhaoq/dsh-dota2ai`. `dota2ai_player_coach` admite hasta **240 s** para investigaciones multipaso entre partidas y modelos de razonamiento más lentos, mientras que `dota2ai_replay_review` propaga la cancelación de inmediato.

</details>

<a id="mcp"></a>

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

<a id="cli"></a>

### 4. CLI (`packages/cli`) y HTTP API

La [API HTTP pública](https://dota2.ai/developers?lang=es#ways-http) limita las peticiones por cliente. Para integrar un producto o aumentar el volumen, consulta [Business](https://dota2.ai/developers?lang=es#business) o [contacta con el equipo](#contribute).

La [CLI](packages/cli/README.md) se ejecuta desde el repositorio. Los siete comandos admiten `--lang en|zh|ru|es` y `--json`. Prueba el marcador y una consulta a la wiki sin conexión.

```bash
git clone https://github.com/qianhaoq/dota2.ai.git && cd dota2.ai && npm ci
node packages/cli/bin/dota2ai.js scoreboard 9091400302 --hero tidehunter --lang es
node packages/cli/bin/dota2ai.js wiki interact axe,bristleback --topics bkb,break --lang es --json
```

<details>
<summary><b>Ejemplos de CLI y API HTTP</b></summary>

~~~text
node packages/cli/bin/dota2ai.js recent <codigo-de-amigo-o-url> --lang es
node packages/cli/bin/dota2ai.js scoreboard 9091400302 --hero tidehunter --lang es
node packages/cli/bin/dota2ai.js ask 9091400302 --hero tidehunter "¿Por qué perdimos la pelea del 25:00?" --lang es
node packages/cli/bin/dota2ai.js matchup tidehunter ursa --rank legend --lang es
node packages/cli/bin/dota2ai.js prepare 9091400302 --dem /path/to/9091400302.dem
node packages/cli/bin/dota2ai.js wiki interact axe,bristleback --topics bkb,break --lang es --json
node packages/cli/bin/dota2ai.js trace
~~~

Consulta [`packages/cli`](packages/cli/README.md) para ver todas las opciones (`recent`, `scoreboard`, `ask`, `matchup`, `prepare`, `wiki`, `trace`) y [`https://dota2.ai/llms.txt`](https://dota2.ai/llms.txt) para los endpoints públicos HTTP JSON.

Para las comprobaciones en serie, `POST /api/agent/:matchId/review/guarded` utiliza los mismos parámetros y cuotas. Cada análisis nuevo exige verificar con el proveedor que queda margen sobre la reserva. Si falla la comprobación, detén la evaluación. Leer un análisis guardado no consume tokens.

Canal dedicado de Grok Bot: al configurar `GROK_CHANNEL_SECRET` (cabecera `X-Dota2ai-Channel-Secret` o `Authorization: Bearer <secret>`, nunca en la URL) y `GROK_CHANNEL_REVIEW_DAILY_MAX` / `GROK_CHANNEL_CHAT_DAILY_MAX`, el tráfico de Grok Bot sobre `/mcp` usa su propia cuota diaria en lugar de compartir el límite de 2/día por IP de salida (manteniendo los límites globales del sitio) y se contabiliza en el canal `grok` en `/stats`.

</details>

<a id="cómo-funciona-y-garantías-de-ingeniería"></a>
<a id="engine"></a>

## Cómo se comprueban los hechos

El agente de análisis (`v190`) empieza con `match_brief`, consulta la repetición y los datos del parche y elige las jugadas. La [verificación](lib/agent/review/verify.js) contrasta referencias, horas y cifras con las consultas de esa ejecución. Los datos sin respaldo pueden corregirse o descartarse. Las [pruebas](lib/agent/evidence.js) se recalculan a partir de la repetición. Los datos ausentes quedan como `null` o en `gaps`. Para saber si podías lanzar una habilidad, vuelve a esa muerte y revisa el maná y los efectos de control. La recarga solo indica cuándo terminó el contador.

Al abrir una definitiva puedes comparar hasta seis usos cercanos de definitivas y Black King Bar del rival en los 12 segundos anteriores y posteriores. Si coinciden los tiempos, se desconoce el orden. Cuando constan el parche, el modo normal y la muerte de Roshan, tras una pelea o la caída de una torre puedes ver antes de qué momento no puede reaparecer. La hora exacta sigue sin conocerse.

En la evidencia del equipamiento puedes ver cuántas veces te mató cada rival destacado antes de que tuvieras el objeto disponible. El segundo número corresponde al total de veces que ese rival te mató durante la partida.

Cuando el entrenador elige un ejemplo, debajo del informe de los diez jugadores aparece el **tiempo de tu partida**. Salta a esa jugada y abre la comparación para ver el otro encuentro. El análisis distingue los usos totales de una habilidad de las muertes sin usarla y puede mostrar si el lanzamiento fue antes de la inmunidad rival o durante ella.

Si faltan comentarios tras la verificación del análisis web, el servidor puede pedir solo los de esos héroes en un paso adicional de hasta 30 segundos dentro del plazo original. Abrir la tabla, cambiar de jugada o comparar partidas no llama al modelo. El servidor reserva cinco segundos para guardar el análisis principal. Si se agota el tiempo de los comentarios, el análisis verificado sigue disponible.

El análisis principal puede incluir diez notas individuales, cada una con su propia verificación. Para comparar, `match_baselines` con `kind=situations` busca en una [biblioteca de repeticiones](docs/HERO_STUDY.md) por versión, héroe, posición y condiciones previas a la acción. Cada héroe cuenta con 10–20 partidas, tres de ellas estudiadas de principio a fin. Despliega una referencia del entrenador para comparar los dos relojes. Los datos de otra partida no demuestran lo ocurrido en la tuya. Si falta un ejemplo compatible, la repetición sigue disponible. Abre la partida citada para ver los rivales de línea, los últimos golpes a los 5 y 10 minutos, las fuentes de ingresos, las primeras habilidades y los objetos usados antes de la jugada.

Las [notas en chino](docs/HERO_STUDY.md#offline-teaching-guide) permiten comparar el mismo minuto de tres partidas. En 37 partidas hay notas de ambos lados de la línea para comparar habilidades, oro de súbditos y el primer uso de cada objeto registrado.

Despliega un jugador y elige «Comparar línea y primeros objetos». Consulta la diferencia de ingresos minuto a minuto y revisa las rotaciones, las torres y el primer uso de objetos entre los minutos 10 y 20. En la consulta posterior a la partida `kind=lane_examples`, `against` exige el mismo rival en la línea. Solo los tiempos de tu partida mueven su repetición. En el mapa se puede medir la distancia entre dos héroes y volver al momento en que se colocó un guardián. Si hay datos de oleadas, las flechas señalan los grupos de avanzada y las cifras incluyen toda la línea.

El resumen de la herramienta puede incluir `players` con los comentarios y tiempos de esta partida. Las entradas de `comparisons` llevan la marca `background_only`. Ver la otra partida conserva el momento seleccionado en la actual.

<details>
<summary><b>Datos, versiones y verificación</b></summary>

<img src="docs/assets/architecture.es.svg" alt="Arquitectura de dota2.ai: el replay .dem de Valve/Perfect World se destila en una traza de ~250 KB, es investigado por 23 herramientas de consulta, validado por verifyReview en código y mostrado con pruebas recalculadas desde la traza" width="100%">

1. **Traza del replay (`packages/review-engine/src/trace`)**: los replays `.dem` de Source 2 desde Valve o Perfect World se extraen en una traza columnar compacta (posiciones de héroes a 1 Hz, lanzamientos, registro de combate, muertes, peleas, objetivos, wards, tiempos de objetos y señales opcionales Trace v5/v6: ranuras neutrales 16/17, modificadores Break/Anti-Heal/Save, telemetría de Smoke, daño/Fragmento del Tormentador, TPs interrumpidos y `exposed_to_enemy` cuando `extractor.visibility_verified === true`) y siempre se leen mediante `linkHeroNames`.

2. **23 herramientas de consulta de hechos y mecánicas (`lib/agent`)**: las herramientas devuelven hechos, referencias de mecánicas verificadas por parche y `gaps` explícitos — el modelo de IA decide qué importó más (sin reglas rígidas de culpa ni builds fijas); el resumen general (`match_brief`) se preinyecta desde el primer turno. El filtrado entre parches (`v137`) filtra entradas de la base de mecánicas según el snapshot de habilidades y objetos de la partida para que partidas de parches anteriores (p. ej. `7.41f`) conserven contramecánicas válidas y se reduzca el riesgo de citar habilidades de versiones posteriores.

Al empezar se leen los identificadores de las acciones de los diez héroes y hasta cuatro muertes del héroe elegido antes del minuto diez. Cada momento conserva su hora original. El informe de muertes se calcula cuando lo pide el entrenador o el jugador.

</details>

<a id="dev"></a>

## Autoalojamiento y desarrollo

Requiere **Node 20.10+**.

### Ejemplos sin clave de API

La demostración local usa respuestas preparadas con consultas y verificaciones reales. No necesita clave del modelo.

~~~sh
npm ci
npm run build
npm run preview:coach
~~~

Abre [Inicio local](http://127.0.0.1:4180/?lang=es) y escribe `9100904020 Jugué con Beastmaster`. Mira [la pelea de Night Stalker y Slark en el 15:40](http://127.0.0.1:4180/r/9080127650?hero=night_stalker&lang=es&t=940). Para PvE prueba `9142103400 Jugué con Sniper`. Consulta [reproducción y clips](docs/REPLAY_DESK.md) y [evaluación](evals/coach/README.md).

### Ejecutar tu servidor

Los análisis en vivo y el chat requieren `DEEPSEEK_API_KEY`. Exporta las variables en tu terminal antes de empezar. `server.js` no carga `.env` automáticamente. En tu servidor, mantén privado el procesador de repeticiones. No guardes claves personales ni historiales de jugadores en registros o almacenamiento del servidor.

```bash
npm ci
cp .env.example .env                     # Exporta las variables en tu shell; server.js no carga .env
npm run start:dev                        # Vite (:5173) + Express (:8080)
```

<details>
<summary><b>Código y despliegue</b></summary>

Tras ejecutar `npm run build && npm start`, Express sirve [robots.txt](https://dota2.ai/robots.txt) y un [mapa del sitio](https://dota2.ai/sitemap.xml) para las páginas de inicio, comunidad, parche, desarrolladores y estadísticas. Cada idioma tiene su propia URL canónica y enlaces a las demás versiones. El mapa excluye los perfiles de jugadores, las partidas y los hilos individuales.

```text
lib/agent/                        Agente de revisión: ciclo, 23 herramientas, verifyReview, pruebas, resumen grupal, chat
lib/data/                         Constantes por parche 7.40–7.42a, base de mecánicas KB, Wiki offline de Dota 2
lib/upstream/                     Clientes multifuente (OpenDota, STRATZ, Steam Web API, Steam GC, odota/parser)
packages/review-engine/src/trace  Constructor de traza columnar y primitivas de consulta
src/studio/, src/inkLesson/, src/agent/, src/coach/, src/patch/, src/developers/, src/community/, src/stats/, src/user/
                                  Repetición, análisis, lección, inicio, jugadores, parches, integraciones, comunidad, estadísticas y perfiles
packages/dsh/, packages/mcp/      Plugin DeepSeek Harness y servidor MCP (Streamable HTTP / stdio)
packages/cli/                     CLI online/offline, consulta de wiki e inspector de trazas
server.js                         Servidor Express
```

Documentación detallada: [`docs/AGENT_PIPELINE.md`](docs/AGENT_PIPELINE.md), [`docs/GAME_UNDERSTANDING.md`](docs/GAME_UNDERSTANDING.md), [`CONTRIBUTING.md`](CONTRIBUTING.md), [`AGENTS.md`](AGENTS.md).

</details>

Comprueba los datos sin conexión con `npm run eval:coach`. Para evaluar decisiones, usa la [guía de evaluación a ciegas](evals/coach/README.md) y [dos partidas de práctica en chino](evals/coach/decision-cases.zh-CN.md). Superar las pruebas de datos no demuestra que el jugador haya mejorado.

<details>
<summary><b>Evaluación, costes y comentarios</b></summary>

Antes de ejecutar un lote, comprueba el saldo, calcula el coste y deja una reserva.

**Base compilada de mecánicas de Dota 2 y evaluación Golden Rubric**: las mecánicas activas de habilidades/objetos se compilan y validan con `node scripts/kb-compile.mjs --check`, y la calidad de coaching se evalúa con `scripts/eval-run.mjs` y `scripts/eval-review.mjs`.

</details>

<a id="contribute"></a>

## Código abierto, comentarios y contacto

¿Has detectado un consejo dudoso? Abre una [incidencia](https://github.com/qianhaoq/dota2.ai/issues) con el ID, héroe, minuto, frase del entrenador y la observación que cambia tu decisión. Omite claves y datos personales. Antes de enviar código, lee [CONTRIBUTING](CONTRIBUTING.md) y [AGENTS](AGENTS.md).

<details>
<summary><b>Comprobaciones antes de enviar cambios</b></summary>

~~~bash
npx tsc --noEmit
npx tsc -p packages/review-engine/tsconfig.json --noEmit
node --check server.js
node scripts/kb-compile.mjs --check
npm run build
npm test
~~~

</details>

- **Repositorio GitHub**: [https://github.com/qianhaoq/dota2.ai](https://github.com/qianhaoq/dota2.ai)
- **Errores y sugerencias**: [https://github.com/qianhaoq/dota2.ai/issues](https://github.com/qianhaoq/dota2.ai/issues)
- **X (novedades y mensajes)**: [https://x.com/kilocean](https://x.com/kilocean)
- **Correo**: [qianhao1229@gmail.com](mailto:qianhao1229@gmail.com)
- **Licencia**: [Apache-2.0](LICENSE) — libre para usar, modificar, autoalojar y crear obras derivadas, también con fines comerciales; conserva la licencia y el archivo [NOTICE](NOTICE). El contenido del juego de Valve y los demás datos de terceros indicados en `NOTICE` no están cubiertos por ella.

## Agradecimientos

- **[OpenDota](https://www.opendota.com/)** (`odota/dotaconstants`, `odota/parser`) — metadatos de partidas, descubrimiento de replays, constantes y estadísticas profesionales.
- **[STRATZ](https://stratz.com/)** — enfrentamientos por rango, tiempos de objetos por posición y variaciones del meta entre parches.
- **[DOTA2 刀塔百科 (`wiki.dota2.com.cn`)](https://wiki.dota2.com.cn/)** — referencia autorizada de mecánicas e interacciones de Dota 2.
- **[Valve Corporation](https://www.dota2.com/) y [Perfect World](https://www.dota2.com.cn/)** — notas oficiales de parches, servidores `.dem` de replays y recursos CDN de Steam.
- **[Dotabuff Open Source](https://github.com/dotabuff)** (`manta`, `d2vpkr`) y **[SteamDatabase](https://steamdb.info/)** — análisis de archivos `.dem` de Source 2 y snapshots de scripts por parche.

<sub>Proyecto hecho por fans, no afiliado ni respaldado por Valve Corporation ni Perfect World. Dota, Dota 2 y Steam son marcas registradas de Valve Corporation.</sub>

[![CI](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml/badge.svg)](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml)
[![Dota 2 Parche 7.42 / 7.42a](https://img.shields.io/badge/Dota%202-7.42%20%2F%207.42a-c23c2a.svg)](https://www.dota2.com/patches/7.42)
[![Plugin DeepSeek Harness](https://img.shields.io/npm/v/%40qianhaoq%2Fdsh-dota2ai?label=DeepSeek%20Harness%20Plugin&color=4d6bfe)](https://www.npmjs.com/package/@qianhaoq/dsh-dota2ai)
[![Licencia: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-d6b46a.svg)](LICENSE)
