import React, { useEffect, useRef, useState } from 'react';
import {
  AgentApiError,
  DEM_UPLOAD_MAX_BYTES,
  DEM_UPLOAD_MIN_BYTES,
  prepareUploadedDem,
  putDemWithProgress,
  requestDemUploadUrl,
} from './api';
import type { Bi, Lang } from './useMatchReviewMachine';

const COPY = {
  title: {
    en: 'Have the local .dem replay file? Upload it for a full replay review',
    zh: '本机留有该局 .dem 录像文件？上传即可升级为完整录像复盘',
    ru: 'Есть локальный файл .dem? Загрузите его для полного разбора реплея',
  },
  sub: {
    en: 'Drop your .dem, .dem.bz2, or .dem.zst file (up to 256 MB) from Steam/steamapps/common/dota 2 beta/game/dota/replays/. We verify the match ID before parsing.',
    zh: '拖入本机 .dem / .dem.bz2 / .dem.zst 文件（最大 256 MB，位于 Steam/.../dota 2 beta/game/dota/replays/）。系统会先校验比赛 ID 再解析。',
    ru: 'Перетащите .dem, .dem.bz2 или .dem.zst (до 256 МБ) из папки Steam/.../dota/replays/. Мы проверим ID матча перед разбором.',
  },
  pickBtn: {
    en: 'Choose .dem file',
    zh: '选择 .dem 录像文件',
    ru: 'Выбрать файл .dem',
  },
  dropHint: {
    en: 'or drag and drop here',
    zh: '或将文件拖放到此处',
    ru: 'или перетащите файл сюда',
  },
  signing: {
    en: 'Preparing secure upload…',
    zh: '正在获取安全上传通道…',
    ru: 'Готовим безопасную загрузку…',
  },
  uploading: {
    en: 'Uploading replay… {pct}%',
    zh: '正在上传录像… {pct}%',
    ru: 'Загрузка реплея… {pct}%',
  },
  parsing: {
    en: 'Verifying match ID & extracting replay timeline…',
    zh: '正在校验比赛 ID 并解析逐秒录像…',
    ru: 'Проверяем ID матча и разбираем реплей…',
  },
  done: {
    en: 'Replay verified! Switching to full .dem review…',
    zh: '录像校验通过！正在切换到完整录像复盘…',
    ru: 'Реплей проверен! Переключаемся на полный разбор…',
  },
  doneRunning: {
    en: 'Replay parsing is already in progress. Refreshing status…',
    zh: '该局录像已在解析中，正在刷新进度…',
    ru: 'Разбор реплея уже идёт. Обновляем статус…',
  },
  resetBtn: {
    en: 'Try another file',
    zh: '换一个文件重试',
    ru: 'Выбрать другой файл',
  },
  errNotAllowed: {
    en: 'Direct .dem upload is only enabled when Valve CDN replay download is unavailable for this match.',
    zh: '仅当本局无法从 Valve CDN 拉取录像时才需要手动上传 .dem 文件。',
    ru: 'Прямая загрузка .dem доступна только если реплей недоступен в Valve CDN.',
  },
  errTooSmall: {
    en: 'This file is too small to be a valid Dota 2 replay.',
    zh: '该文件过小，不是有效的 Dota 2 录像文件。',
    ru: 'Файл слишком мал для корректного реплея Dota 2.',
  },
  errTooLarge: {
    en: 'This file exceeds the 256 MB upload limit. Compress it as .dem.bz2 or .dem.zst and try again.',
    zh: '文件超过 256 MB 上限。可压缩为 .dem.bz2 或 .dem.zst 后再上传。',
    ru: 'Файл превышает лимит 256 МБ. Сожмите его в .dem.bz2 или .dem.zst и попробуйте снова.',
  },
  errExt: {
    en: 'Unsupported file type. Please choose a .dem, .bz2, or .zst replay file.',
    zh: '文件格式不支持，请选择 .dem、.bz2 或 .zst 录像文件。',
    ru: 'Неподдерживаемый формат. Выберите файл .dem, .bz2 или .zst.',
  },
  errWrongMatch: {
    en: 'This replay belongs to a different match ID. Please upload the .dem file for match #{id}.',
    zh: '这份录像对应的比赛 ID 与本局不符，请上传比赛 #{id} 的 .dem 文件。',
    ru: 'Этот реплей относится к другому матчу. Загрузите файл .dem для матча #{id}.',
  },
  errInvalidReplay: {
    en: 'The uploaded file is not a readable Dota 2 Source 2 replay.',
    zh: '上传的文件不是可读取的 Dota 2 Source 2 录像。',
    ru: 'Загруженный файл не является корректным реплеем Dota 2 Source 2.',
  },
  errRate: {
    en: 'Too many upload attempts right now. Please wait a few minutes and try again.',
    zh: '当前上传次数过多，请几分钟后再试。',
    ru: 'Слишком много попыток загрузки. Подождите пару минут и повторите.',
  },
  errUnavailable: {
    en: 'Direct .dem upload is temporarily unavailable on this server.',
    zh: '当前服务器暂未开启或暂停了直接上传 .dem 功能。',
    ru: 'Прямая загрузка .dem сейчас недоступна на этом сервере.',
  },
  errGeneric: {
    en: 'Upload or replay parsing did not finish. Please check the file and try again.',
    zh: '上传或录像解析未完成，请检查文件后重试。',
    ru: 'Не удалось завершить загрузку или разбор реплея. Проверьте файл и попробуйте снова.',
  },
} as const;

const ACCEPTED_EXT_RE = /\.(dem|bz2|zst)$/i;

type UploadPhase = 'idle' | 'signing' | 'uploading' | 'parsing' | 'done' | 'done_running' | 'error';

export interface DemUploadCardProps {
  matchId: string;
  lang: Lang;
  compact?: boolean;
  onUploaded: () => void | Promise<void>;
}

export const DemUploadCard: React.FC<DemUploadCardProps> = ({ matchId, lang, compact = false, onUploaded }) => {
  const t = (b: Bi) => b[lang] ?? b.en;
  const inputRef = useRef<HTMLInputElement>(null);
  const acRef = useRef<AbortController | null>(null);
  const opSeqRef = useRef(0);
  const [phase, setPhase] = useState<UploadPhase>('idle');
  const [progress, setProgress] = useState(0);
  const [fileName, setFileName] = useState<string | null>(null);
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
    setErrorMsg(null);
    setDragOver(false);
    return () => {
      opSeqRef.current += 1;
      acRef.current?.abort();
      acRef.current = null;
    };
  }, [matchId]);

  const mapReason = (reason: string): string => {
    if (reason === 'wrong_match') return t(COPY.errWrongMatch).replace('{id}', matchId);
    if (reason === 'invalid_replay') return t(COPY.errInvalidReplay);
    if (reason === 'too_large') return t(COPY.errTooLarge);
    if (reason === 'rate_limited') return t(COPY.errRate);
    if (reason === 'upload_not_allowed') return t(COPY.errNotAllowed);
    if (reason === 'upload_not_configured' || reason === 'unavailable') return t(COPY.errUnavailable);
    return t(COPY.errGeneric);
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
    if (file.size > DEM_UPLOAD_MAX_BYTES) {
      setPhase('error');
      setErrorMsg(t(COPY.errTooLarge));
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

  const reset = () => {
    opSeqRef.current += 1;
    acRef.current?.abort();
    acRef.current = null;
    setPhase('idle');
    setProgress(0);
    setErrorMsg(null);
    setFileName(null);
  };

  return (
    <section
      className={`ag-dem-upload${compact ? ' is-compact' : ''}${dragOver ? ' is-drag' : ''}`}
      aria-label={t(COPY.title)}
      onDragOver={(e) => { e.preventDefault(); if (!busy) setDragOver(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false); }}
      onDrop={onDrop}
    >
      <div className="ag-dem-upload-head">
        <strong>{t(COPY.title)}</strong>
        <p className="ag-dem-upload-sub">{t(COPY.sub)}</p>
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
        <div className="ag-dem-dropzone">
          <button
            type="button"
            className="ag-btn"
            onClick={() => inputRef.current?.click()}
          >
            {t(COPY.pickBtn)}
          </button>
          <span className="ag-dem-drop-hint">{t(COPY.dropHint)}</span>
        </div>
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
        <p className="ag-dem-done" role="status">{t(phase === 'done' ? COPY.done : COPY.doneRunning)}</p>
      )}

      {phase === 'error' && (
        <div className="ag-dem-error-wrap">
          <p className="ag-warn" role="alert">{errorMsg ?? t(COPY.errGeneric)}</p>
          <button type="button" className="ag-btn" onClick={reset}>
            {t(COPY.resetBtn)}
          </button>
        </div>
      )}
    </section>
  );
};
