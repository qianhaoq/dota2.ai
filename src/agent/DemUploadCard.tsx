import React, { useEffect, useRef, useState } from 'react';
import {
  AgentApiError,
  DEM_UPLOAD_MAX_BYTES,
  DEM_UPLOAD_MIN_BYTES,
  prepareUploadedDem,
  putDemWithProgress,
  requestDemUploadUrl,
} from './api';
import { useDota2AiRuntime, type LocalDemImportRequest } from '../runtime/dota2aiRuntime';
import type { Bi, Lang } from './useMatchReviewMachine';

const LOCAL_RAW_DEM_MAX_BYTES = 512 * 1024 * 1024;

const COPY = {
  title: {
    en: 'Have the local .dem replay file? Upload it for a full replay review',
    zh: '本机留有该局 .dem 录像文件？上传即可升级为完整录像复盘',
    ru: 'Есть локальный файл .dem? Загрузите его для полного разбора реплея',
    es: '¿Tienes el archivo .dem local? Súbelo para obtener el análisis completo de la repetición',
  },
  sub: {
    en: 'Drop your .dem, .dem.bz2, or .dem.zst file (up to 256 MB) from Steam/steamapps/common/dota 2 beta/game/dota/replays/. We verify the match ID before parsing.',
    zh: '拖入本机 .dem / .dem.bz2 / .dem.zst 文件（最大 256 MB，位于 Steam/.../dota 2 beta/game/dota/replays/）。系统会先校验比赛 ID 再解析。',
    ru: 'Перетащите .dem, .dem.bz2 или .dem.zst (до 256 МБ) из папки Steam/.../dota/replays/. Мы проверим ID матча перед разбором.',
    es: 'Suelta tu archivo .dem, .dem.bz2 o .dem.zst (hasta 256 MB) desde Steam/steamapps/common/dota 2 beta/game/dota/replays/. Comprobamos el ID de la partida antes de procesarlo.',
  },
  localTitle: {
    en: 'Have the local .dem replay file? Parse it locally for a full replay review',
    zh: '本机留有该局 .dem 录像文件？直接本地解析即可升级为完整录像复盘',
    ru: 'Есть локальный файл .dem? Разберите его локально для полного анализа',
    es: '¿Tienes el archivo .dem local? Procésalo en tu equipo para el análisis completo',
  },
  localSub: {
    en: 'Parses directly on this machine with your configured dota-extract binary (no cloud upload). Pick or drop the .dem/.bz2/.zst file, scan your Steam replays folder, or paste its local path.',
    zh: '使用本机配置的 dota-extract 直接离线解析（无需上传云端）。可选择/拖入 .dem/.bz2/.zst 文件、一键扫描 Steam 录像目录，或直接粘贴本机文件路径。',
    ru: 'Разбор выполняется локально через настроенный dota-extract (без загрузки в облако). Выберите файл .dem/.bz2/.zst, просканируйте папку реплеев Steam или вставьте локальный путь.',
    es: 'Se procesa directamente en este equipo con tu binario dota-extract configurado (sin subir a la nube). Elige o arrastra el archivo .dem/.bz2/.zst, escanea tu carpeta de repeticiones de Steam o pega la ruta local.',
  },
  pickBtn: {
    en: 'Choose .dem file',
    zh: '选择 .dem 录像文件',
    ru: 'Выбрать файл .dem',
    es: 'Elegir archivo .dem',
  },
  scanBtn: {
    en: 'Scan Steam replays',
    zh: '扫描 Steam 录像目录',
    ru: 'Найти в папке Steam',
    es: 'Escanear repeticiones de Steam',
  },
  importPathBtn: {
    en: 'Import path',
    zh: '导入路径',
    ru: 'Импортировать',
    es: 'Importar ruta',
  },
  pathPlaceholder: {
    en: '/path/to/replays/{id}.dem',
    zh: '输入本机路径，例如 ~/.../replays/{id}.dem',
    ru: '/путь/к/replays/{id}.dem',
    es: '/ruta/a/replays/{id}.dem',
  },
  pathAria: {
    en: 'Local .dem file path',
    zh: '本机 .dem 文件路径',
    ru: 'Локальный путь к файлу .dem',
    es: 'Ruta local del archivo .dem',
  },
  dropHint: {
    en: 'or drag and drop here',
    zh: '或将文件拖放到此处',
    ru: 'или перетащите файл сюда',
    es: 'o arrástralo y suéltalo aquí',
  },
  signing: {
    en: 'Preparing secure upload…',
    zh: '正在获取安全上传通道…',
    ru: 'Готовим безопасную загрузку…',
    es: 'Preparando subida segura…',
  },
  uploading: {
    en: 'Uploading replay… {pct}%',
    zh: '正在上传录像… {pct}%',
    ru: 'Загрузка реплея… {pct}%',
    es: 'Subiendo repetición… {pct}%',
  },
  parsing: {
    en: 'Verifying match ID & extracting replay timeline…',
    zh: '正在校验比赛 ID 并解析逐秒录像…',
    ru: 'Проверяем ID матча и разбираем реплей…',
    es: 'Verificando el ID de la partida y extrayendo la repetición…',
  },
  done: {
    en: 'Replay verified! Switching to full .dem review…',
    zh: '录像校验通过！正在切换到完整录像复盘…',
    ru: 'Реплей проверен! Переключаемся на полный разбор…',
    es: '¡Repetición verificada! Cambiando al análisis completo de .dem…',
  },
  doneRunning: {
    en: 'Replay parsing is already in progress. Refreshing status…',
    zh: '该局录像已在解析中，正在刷新进度…',
    ru: 'Разбор реплея уже идёт. Обновляем статус…',
    es: 'El procesamiento de la repetición ya está en marcha. Actualizando estado…',
  },
  resetBtn: {
    en: 'Try another file',
    zh: '换一个文件重试',
    ru: 'Выбрать другой файл',
    es: 'Probar con otro archivo',
  },
  errNotAllowed: {
    en: 'Direct .dem upload is only enabled when Valve CDN replay download is unavailable for this match.',
    zh: '仅当本局无法从 Valve CDN 拉取录像时才需要手动上传 .dem 文件。',
    ru: 'Прямая загрузка .dem доступна только если реплей недоступен в Valve CDN.',
    es: 'La subida directa de .dem solo se habilita cuando la descarga desde el CDN de Valve no está disponible para esta partida.',
  },
  errTooSmall: {
    en: 'This file is too small to be a valid Dota 2 replay.',
    zh: '该文件过小，不是有效的 Dota 2 录像文件。',
    ru: 'Файл слишком мал для корректного реплея Dota 2.',
    es: 'Este archivo es demasiado pequeño para ser una repetición válida de Dota 2.',
  },
  errTooLarge: {
    en: 'This file exceeds the 256 MB upload limit. Compress it as .dem.bz2 or .dem.zst and try again.',
    zh: '文件超过 256 MB 上限。可压缩为 .dem.bz2 或 .dem.zst 后再上传。',
    ru: 'Файл превышает лимит 256 МБ. Сожмите его в .dem.bz2 или .dem.zst и попробуйте снова.',
    es: 'Este archivo supera el límite de 256 MB. Comprímelo como .dem.bz2 o .dem.zst e inténtalo de nuevo.',
  },
  errLocalTooLarge: {
    en: 'This replay file exceeds the local parser size limit (512 MB raw .dem / 256 MB compressed).',
    zh: '该录像文件超过本机解析大小限制（未压缩 .dem 512 MB / 压缩包 256 MB）。',
    ru: 'Файл превышает лимит локального парсера (512 МБ .dem / 256 МБ сжатый).',
    es: 'Este archivo supera el límite del analizador local (512 MB .dem sin comprimir / 256 MB comprimido).',
  },
  errExt: {
    en: 'Unsupported file type. Please choose a .dem, .bz2, or .zst replay file.',
    zh: '文件格式不支持，请选择 .dem、.bz2 或 .zst 录像文件。',
    ru: 'Неподдерживаемый формат. Выберите файл .dem, .bz2 или .zst.',
    es: 'Tipo de archivo no compatible. Elige una repetición .dem, .bz2 o .zst.',
  },
  errWrongMatch: {
    en: 'This replay belongs to a different match ID. Please provide the .dem file for match #{id}.',
    zh: '这份录像对应的比赛 ID 与本局不符，请提供比赛 #{id} 的 .dem 文件。',
    ru: 'Этот реплей относится к другому матчу. Укажите файл .dem для матча #{id}.',
    es: 'Esta repetición corresponde a otro ID de partida. Proporciona el archivo .dem de la partida #{id}.',
  },
  errInvalidReplay: {
    en: 'The selected file is not a readable Dota 2 Source 2 replay (check path and format).',
    zh: '所选文件不是可读取的 Dota 2 Source 2 录像（请检查绝对路径与文件格式）。',
    ru: 'Выбранный файл не является корректным реплеем Dota 2 Source 2 (проверьте путь и формат).',
    es: 'El archivo seleccionado no es una repetición legible de Dota 2 Source 2 (comprueba la ruta y el formato).',
  },
  errNotFound: {
    en: 'Could not find a matching local .dem file in your Steam replays folder. Paste its full path below or configure replaysDir.',
    zh: '未在 Steam 录像目录中找到本局 .dem 文件。请在下方粘贴完整绝对路径，或在配置中设置 replaysDir。',
    ru: 'Файл .dem для этого матча не найден в папке Steam. Вставьте полный путь ниже или настройте replaysDir.',
    es: 'No se encontró un archivo .dem coincidente en tu carpeta de repeticiones de Steam. Pega la ruta completa abajo o configura replaysDir.',
  },
  errBrowserPath: {
    en: 'Your browser hides full local paths and this file was not found in Steam replaysDir. Paste its full path in the box below.',
    zh: '当前浏览器环境隐藏了文件完整路径，且 Steam 录像目录中未找到该文件。请在下方输入框粘贴完整绝对路径。',
    ru: 'Браузер скрывает полный путь к файлу, а в папке Steam файл не найден. Вставьте полный путь в поле ниже.',
    es: 'Tu navegador oculta las rutas locales completas y el archivo no se encontró en replaysDir de Steam. Pega la ruta completa en el campo de abajo.',
  },
  errNoExtractor: {
    en: 'Local dota-extract binary is not configured in DSH (set extractorBin in cordis.patch.yml).',
    zh: 'DSH 尚未配置本地 dota-extract 可执行文件路径（请在 cordis.patch.yml 中设置 extractorBin）。',
    ru: 'В DSH не настроен бинарник dota-extract (укажите extractorBin в cordis.patch.yml).',
    es: 'El binario local dota-extract no está configurado en DSH (define extractorBin en cordis.patch.yml).',
  },
  errRate: {
    en: 'Too many upload attempts right now. Please wait a few minutes and try again.',
    zh: '当前上传次数过多，请几分钟后再试。',
    ru: 'Слишком много попыток загрузки. Подождите пару минут и повторите.',
    es: 'Demasiados intentos de subida ahora mismo. Espera unos minutos e inténtalo de nuevo.',
  },
  errUnavailable: {
    en: 'Direct .dem import is temporarily unavailable right now.',
    zh: '当前暂不可用，请稍后重试。',
    ru: 'Импорт .dem временно недоступен.',
    es: 'La importación directa de .dem no está disponible temporalmente.',
  },
  errGeneric: {
    en: 'Replay import or parsing did not finish. Please check the file and try again.',
    zh: '录像导入或解析未完成，请检查文件后重试。',
    ru: 'Не удалось завершить импорт или разбор реплея. Проверьте файл и попробуйте снова.',
    es: 'No se pudo completar la importación o el procesamiento de la repetición. Comprueba el archivo e inténtalo de nuevo.',
  },
} as const;

const ACCEPTED_EXT_RE = /\.(dem|bz2|zst)$/i;
const RAW_DEM_EXT_RE = /\.dem$/i;

function resolveElectronFilePath(file: File): string | null {
  try {
    const direct = (file as File & { path?: unknown }).path;
    if (typeof direct === 'string' && direct.trim()) return direct.trim();
    const w = typeof window !== 'undefined' ? (window as unknown as { electron?: { webUtils?: { getPathForFile?: (f: File) => string } } }) : null;
    const fromWebUtils = w?.electron?.webUtils?.getPathForFile?.(file);
    if (typeof fromWebUtils === 'string' && fromWebUtils.trim()) return fromWebUtils.trim();
  } catch {
    // Non-Electron or sandboxed webview without path bridge.
  }
  return null;
}

type UploadPhase = 'idle' | 'signing' | 'uploading' | 'parsing' | 'done' | 'done_running' | 'error';

export interface DemUploadCardProps {
  matchId: string;
  lang: Lang;
  mode?: 'upload' | 'local';
  compact?: boolean;
  onUploaded: () => void | Promise<void>;
}

export const DemUploadCard: React.FC<DemUploadCardProps> = ({
  matchId,
  lang,
  mode = 'upload',
  compact = false,
  onUploaded,
}) => {
  const t = (b: Bi) => b[lang] ?? b.en;
  const runtime = useDota2AiRuntime();
  const isLocal = mode === 'local';
  const inputRef = useRef<HTMLInputElement>(null);
  const acRef = useRef<AbortController | null>(null);
  const opSeqRef = useRef(0);
  const [phase, setPhase] = useState<UploadPhase>('idle');
  const [progress, setProgress] = useState(0);
  const [fileName, setFileName] = useState<string | null>(null);
  const [localPathInput, setLocalPathInput] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const busy = phase === 'signing' || phase === 'uploading' || phase === 'parsing';

  // Abort in-flight upload / parse and reset card state on unmount or match navigation.
  useEffect(() => {
    opSeqRef.current += 1;
    acRef.current?.abort();
    acRef.current = null;
    setPhase('idle');
    setProgress(0);
    setFileName(null);
    setLocalPathInput('');
    setErrorMsg(null);
    setDragOver(false);
    return () => {
      opSeqRef.current += 1;
      acRef.current?.abort();
      acRef.current = null;
    };
  }, [matchId]);

  const mapReason = (reason: string, fromBrowserFile = false): string => {
    if (reason === 'wrong_match') return t(COPY.errWrongMatch).replace('{id}', matchId);
    if (reason === 'invalid_replay') return t(COPY.errInvalidReplay);
    if (reason === 'too_large') return t(isLocal ? COPY.errLocalTooLarge : COPY.errTooLarge);
    if (reason === 'file_not_found') return t(fromBrowserFile ? COPY.errBrowserPath : COPY.errNotFound);
    if (reason === 'no_extractor') return t(COPY.errNoExtractor);
    if (reason === 'rate_limited') return t(COPY.errRate);
    if (reason === 'upload_not_allowed') return t(COPY.errNotAllowed);
    if (reason === 'upload_not_configured' || reason === 'unavailable') return t(COPY.errUnavailable);
    return t(COPY.errGeneric);
  };

  const runLocalImport = async (req: LocalDemImportRequest, label: string | null, fromBrowserFile = false) => {
    if (busy) return;
    if (!runtime.importLocalDem) {
      setPhase('error');
      setErrorMsg(t(COPY.errUnavailable));
      return;
    }
    setErrorMsg(null);
    setFileName(label);

    const seq = ++opSeqRef.current;
    acRef.current?.abort();
    const ac = new AbortController();
    acRef.current = ac;
    const isStale = () => opSeqRef.current !== seq || ac.signal.aborted;

    try {
      setPhase('parsing');
      setProgress(100);
      const res = await runtime.importLocalDem(req, ac.signal);
      if (isStale()) return;
      if (res.ok) {
        setPhase('done');
        await onUploaded();
        return;
      }
      if (res.reason === 'busy') {
        setPhase('done_running');
        await onUploaded();
        return;
      }
      setPhase('error');
      setErrorMsg(mapReason(res.reason ?? 'extract_failed', fromBrowserFile));
    } catch (err) {
      if (isStale() || (err as Error)?.name === 'AbortError') return;
      setPhase('error');
      setErrorMsg(t(COPY.errGeneric));
    } finally {
      if (acRef.current === ac) acRef.current = null;
    }
  };

  const handleFile = async (file: File | null | undefined) => {
    if (!file || busy) return;
    setErrorMsg(null);
    setFileName(file.name);
    if (!ACCEPTED_EXT_RE.test(file.name)) {
      setPhase('error');
      setErrorMsg(t(COPY.errExt));
      return;
    }
    if (file.size < DEM_UPLOAD_MIN_BYTES) {
      setPhase('error');
      setErrorMsg(t(COPY.errTooSmall));
      return;
    }
    const maxBytes = isLocal && RAW_DEM_EXT_RE.test(file.name) ? LOCAL_RAW_DEM_MAX_BYTES : DEM_UPLOAD_MAX_BYTES;
    if (file.size > maxBytes) {
      setPhase('error');
      setErrorMsg(t(isLocal ? COPY.errLocalTooLarge : COPY.errTooLarge));
      return;
    }

    if (isLocal) {
      const resolvedPath = resolveElectronFilePath(file);
      if (resolvedPath) {
        await runLocalImport({ matchId, demPath: resolvedPath }, file.name, false);
      } else {
        await runLocalImport({ matchId, fileName: file.name }, file.name, true);
      }
      return;
    }

    const seq = ++opSeqRef.current;
    acRef.current?.abort();
    const ac = new AbortController();
    acRef.current = ac;
    const isStale = () => opSeqRef.current !== seq || ac.signal.aborted;

    const completeRefresh = async (nextPhase: 'done' | 'done_running') => {
      setPhase(nextPhase);
      await onUploaded();
    };

    try {
      setPhase('signing');
      setProgress(0);
      const signed = await requestDemUploadUrl(matchId, file.size, ac.signal);
      if (isStale()) return;
      if ('status' in signed) {
        await completeRefresh(signed.status === 'ready' ? 'done' : 'done_running');
        return;
      }
      if (typeof signed.upload_url !== 'string' || !signed.upload_url.startsWith('https://') || typeof signed.upload_key !== 'string' || !signed.upload_key) {
        setPhase('error');
        setErrorMsg(t(COPY.errGeneric));
        return;
      }

      setPhase('uploading');
      await putDemWithProgress(signed.upload_url, file, (pct) => {
        if (!isStale()) setProgress(pct);
      }, ac.signal);
      if (isStale()) return;

      setPhase('parsing');
      const prep = await prepareUploadedDem(matchId, signed.upload_key, ac.signal);
      if (isStale()) return;
      if (prep.status === 'ready') {
        await completeRefresh('done');
        return;
      }
      if (prep.status === 'running') {
        await completeRefresh('done_running');
        return;
      }
      if (prep.status === 'failed') {
        setPhase('error');
        setErrorMsg(mapReason(prep.reason));
        return;
      }
      setPhase('error');
      setErrorMsg(t(COPY.errUnavailable));
    } catch (err) {
      if (isStale() || (err as Error)?.name === 'AbortError') return;
      setPhase('error');
      if (err instanceof AgentApiError) {
        if (err.status === 429 || err.code === 'rate_limited') setErrorMsg(t(COPY.errRate));
        else if (err.status === 413 || err.code === 'too_large') setErrorMsg(t(COPY.errTooLarge));
        else if (err.status === 503 && err.code === 'upload_not_configured') setErrorMsg(t(COPY.errUnavailable));
        else setErrorMsg(mapReason(err.code));
      } else {
        setErrorMsg(t(COPY.errGeneric));
      }
    } finally {
      if (acRef.current === ac) acRef.current = null;
    }
  };

  const onInputChange: React.ChangeEventHandler<HTMLInputElement> = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    void handleFile(file);
  };

  const onDrop: React.DragEventHandler<HTMLDivElement> = (e) => {
    e.preventDefault();
    setDragOver(false);
    if (busy) return;
    const file = e.dataTransfer?.files?.[0];
    void handleFile(file);
  };

  const onLocalPathSubmit: React.FormEventHandler<HTMLFormElement> = (e) => {
    e.preventDefault();
    const cleaned = localPathInput.trim();
    if (!cleaned || busy) return;
    void runLocalImport({ matchId, demPath: cleaned }, cleaned, false);
  };

  const reset = () => {
    opSeqRef.current += 1;
    acRef.current?.abort();
    acRef.current = null;
    setPhase('idle');
    setProgress(0);
    setErrorMsg(null);
    setFileName(null);
  };

  const titleCopy = isLocal ? COPY.localTitle : COPY.title;
  const subCopy = isLocal ? COPY.localSub : COPY.sub;

  return (
    <section
      className={`ag-dem-upload${compact ? ' is-compact' : ''}${dragOver ? ' is-drag' : ''}`}
      aria-label={t(titleCopy)}
      onDragOver={(e) => { e.preventDefault(); if (!busy) setDragOver(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false); }}
      onDrop={onDrop}
    >
      <div className="ag-dem-upload-head">
        <strong>{t(titleCopy)}</strong>
        <p className="ag-dem-upload-sub">{t(subCopy)}</p>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept=".dem,.bz2,.zst"
        className="ag-dem-input"
        onChange={onInputChange}
        disabled={busy}
        aria-label={t(COPY.pickBtn)}
      />

      {phase === 'idle' && (
        <>
          <div className="ag-dem-dropzone">
            <button
              type="button"
              className="ag-btn"
              onClick={() => inputRef.current?.click()}
            >
              {t(COPY.pickBtn)}
            </button>
            {isLocal && (
              <button
                type="button"
                className="ag-btn"
                onClick={() => void runLocalImport({ matchId }, null, false)}
              >
                {t(COPY.scanBtn)}
              </button>
            )}
            <span className="ag-dem-drop-hint">{t(COPY.dropHint)}</span>
          </div>
          {isLocal && (
            <form className="ag-dem-local-path-row" onSubmit={onLocalPathSubmit}>
              <input
                type="text"
                className="ag-dem-path-input"
                value={localPathInput}
                onChange={(e) => setLocalPathInput(e.target.value)}
                placeholder={t(COPY.pathPlaceholder).replace('{id}', matchId)}
                aria-label={t(COPY.pathAria)}
              />
              <button type="submit" className="ag-btn" disabled={!localPathInput.trim()}>
                {t(COPY.importPathBtn)}
              </button>
            </form>
          )}
        </>
      )}

      {busy && (
        <div className="ag-dem-progress-wrap" role="status" aria-live="polite">
          <p className="ag-dem-status">
            {phase === 'signing' && t(COPY.signing)}
            {phase === 'uploading' && t(COPY.uploading).replace('{pct}', String(progress))}
            {phase === 'parsing' && t(COPY.parsing)}
            {fileName ? ` (${fileName})` : ''}
          </p>
          <div className="ag-dem-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={phase === 'parsing' ? 100 : progress}>
            <div className="ag-dem-bar-fill" style={{ width: `${phase === 'parsing' ? 100 : progress}%` }} />
          </div>
        </div>
      )}

      {(phase === 'done' || phase === 'done_running') && (
        <div className={phase === 'done_running' && isLocal ? 'ag-dem-error-wrap' : undefined}>
          <p className="ag-dem-done" role="status">{t(phase === 'done' ? COPY.done : COPY.doneRunning)}</p>
          {phase === 'done_running' && isLocal && (
            <button type="button" className="ag-btn" onClick={reset}>
              {t(COPY.resetBtn)}
            </button>
          )}
        </div>
      )}

      {phase === 'error' && (
        <div className="ag-dem-error-wrap">
          <p className="ag-warn" role="alert">{errorMsg ?? t(COPY.errGeneric)}</p>
          {isLocal && (
            <form className="ag-dem-local-path-row" onSubmit={onLocalPathSubmit}>
              <input
                type="text"
                className="ag-dem-path-input"
                value={localPathInput}
                onChange={(e) => setLocalPathInput(e.target.value)}
                placeholder={t(COPY.pathPlaceholder).replace('{id}', matchId)}
                aria-label={t(COPY.pathAria)}
              />
              <button type="submit" className="ag-btn" disabled={!localPathInput.trim()}>
                {t(COPY.importPathBtn)}
              </button>
            </form>
          )}
          <button type="button" className="ag-btn" onClick={reset}>
            {t(COPY.resetBtn)}
          </button>
        </div>
      )}
    </section>
  );
};
