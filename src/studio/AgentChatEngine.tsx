import React from 'react';
import type { ToolStep } from '../agent/api';
import { CoachProse } from '../coach/CoachProse';
import { OwnModelCallout } from '../coach/OwnModel';
import type { Lang } from '../coach/ui';
import type { Limit } from '../coach/ModelLimit';
import './studio.css';

/**
 * Unified turn model shared across Match Chat, Patch Advisor, and Player Coach Ask.
 * Carries optional server-signed `turn_manifest` for deterministic multi-turn replay
 * without trusting client-supplied `clean` flags.
 */
export interface AgentChatTurn {
  id?: number;
  q: string;
  a: string;
  steps: ToolStep[];
  pending: boolean;
  verified?: boolean;
  turn_manifest?: string;
  error?: string;
  unverified?: string[];
  refused?: 'refused' | 'daily' | 'caller_daily';
  limit?: Limit;
}

export interface AgentChatCopy {
  you: string;
  assistant: string;
  thinking: string;
  unverified: string;
  retry?: string;
  stop: string;
  send: string;
  placeholder: string;
  logLabel: string;
}

export interface AgentChatLogProps {
  turns: AgentChatTurn[];
  lang: Lang;
  copy: AgentChatCopy;
  formatStep: (step: ToolStep) => string;
  onRetry?: (turn: AgentChatTurn) => void;
  onByokSaved?: (turn: AgentChatTurn) => void;
  byokSupported?: boolean;
  logRef?: React.RefObject<HTMLDivElement>;
  className?: string;
}

/**
 * Shared verified multi-turn agent conversation renderer:
 * live tool-step trail, streaming prose (`CoachProse`), unverified disclosure banner,
 * error retry action, and inline BYOK fallback callout.
 */
export const AgentChatLog: React.FC<AgentChatLogProps> = ({
  turns,
  lang,
  copy,
  formatStep,
  onRetry,
  onByokSaved,
  byokSupported = true,
  logRef,
  className = '',
}) => {
  if (turns.length === 0) return null;
  return (
    <div
      ref={logRef}
      className={`st-chat-log${className ? ` ${className}` : ''}`}
      role="log"
      aria-live="polite"
      aria-label={copy.logLabel}
    >
      {turns.map((turn, idx) => (
        <div key={turn.id ?? idx} className="st-chat-turn">
          <div className="st-chat-q">
            <span className="st-chat-who">{copy.you}</span>
            <p>{turn.q}</p>
          </div>
          <div className="st-chat-a">
            <span className="st-chat-who">{copy.assistant}</span>
            {turn.steps.length > 0 && (
              <ul className="st-chat-steps">
                {turn.steps.map((s, si) => (
                  <li key={`${s.tool}-${si}`} className={turn.pending && si === turn.steps.length - 1 ? 'is-live' : ''}>
                    {formatStep(s)}
                  </li>
                ))}
              </ul>
            )}
            {turn.pending && !turn.a && turn.steps.length === 0 && (
              <p className="st-chat-thinking">{copy.thinking}</p>
            )}
            {turn.a && (
              <div className="st-chat-prose">
                <CoachProse text={turn.a} lang={lang} />
              </div>
            )}
            {!turn.pending && turn.unverified && turn.unverified.length > 0 && (
              <p className="st-chat-unverified" role="note">
                <strong>{copy.unverified}</strong> {turn.unverified.join(', ')}
              </p>
            )}
            {turn.error && (
              <div className="st-chat-err" role={turn.limit?undefined:'alert'}>
                {!turn.limit && <p>{turn.error}</p>}
                {onRetry && !turn.pending && (
                  <button type="button" className="st-chat-retry" onClick={() => onRetry(turn)}>
                    {copy.retry ?? copy.send}
                  </button>
                )}
                {(turn.refused || turn.limit) && (
                  <OwnModelCallout
                    where="chat"
                    limit={turn.limit}
                    daily={turn.refused === 'daily'}
                    callerDaily={turn.refused === 'caller_daily'}
                    byokSupported={byokSupported}
                    onByokReady={onByokSaved ? () => onByokSaved(turn) : undefined}
                  />
                )}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
};

export interface AgentChatComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop?: () => void;
  busy: boolean;
  copy: Pick<AgentChatCopy, 'placeholder' | 'send' | 'stop'>;
  inputRef?: React.RefObject<HTMLTextAreaElement>;
  anchorLabel?: string | null;
  onClearAnchor?: () => void;
  clearAnchorLabel?: string;
  note?: string | null;
  maxLength?: number;
  rows?: number;
  className?: string;
}

/**
 * Shared accessible agent prompt composer with Shift+Enter newline, Enter submit,
 * optional contextual anchor chip, validation notice, and Stop control while streaming.
 */
export const AgentChatComposer: React.FC<AgentChatComposerProps> = ({
  value,
  onChange,
  onSubmit,
  onStop,
  busy,
  copy,
  inputRef,
  anchorLabel = null,
  onClearAnchor,
  clearAnchorLabel = 'Clear',
  note = null,
  maxLength,
  rows = 2,
  className = '',
}) => (
  <form
    className={`st-chat-form${className ? ` ${className}` : ''}`}
    onSubmit={(e) => {
      e.preventDefault();
      if (!busy) onSubmit();
    }}
  >
    {anchorLabel && (
      <div className="st-chat-anchor">
        <span>{anchorLabel}</span>
        {onClearAnchor && (
          <button type="button" onClick={onClearAnchor} aria-label={clearAnchorLabel}>
            ×
          </button>
        )}
      </div>
    )}
    <div className="st-chat-row">
      <textarea
        ref={inputRef}
        rows={rows}
        value={value}
        maxLength={maxLength}
        placeholder={copy.placeholder}
        aria-label={copy.placeholder}
        disabled={busy}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (!busy) onSubmit();
          }
        }}
      />
      {busy && onStop ? (
        <button type="button" className="st-chat-stop" onClick={onStop}>
          {copy.stop}
        </button>
      ) : (
        <button type="submit" className="st-chat-send" disabled={busy || !value.trim()}>
          {copy.send}
        </button>
      )}
    </div>
    {note && <p className="st-chat-note" role="alert">{note}</p>}
  </form>
);
