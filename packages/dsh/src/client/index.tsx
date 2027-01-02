import React from 'react';
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store';
import { configureDota2AiRuntime } from '../../../../src/runtime/dota2aiRuntime';
import { leaveIntent } from '../../../../src/coach/reviewIntent';
import { clearAgentCaches } from '../../../../src/agent/api';
import tokensCss from '../../../../src/styles/tokens.css';
import coachCss from '../../../../src/coach/coach.css';
import cardsCss from '../../../../src/coach/cards.css';
import heroCoachCss from '../../../../src/coach/heroCoach.css';
import agentCss from '../../../../src/agent/agent.css';
import posterCss from '../../../../src/agent/poster.css';
import posterHomeCss from '../../../../src/coach/poster.css';
import patchCss from '../../../../src/patch/patch.css';
import pveCss from '../../../../src/pve/pve.css';
import practiceCss from '../../../../src/pve/practice.css';
import combatCss from '../../../../src/pve/combat.css';
import mineCss from '../../../../src/pve/mine.css';
import n5Css from '../../../../src/pve/n5.css';
import studioCss from '../../../../src/studio/studio.css';
import fieldCss from '../../../../src/studio/field.css';
import casePanelCss from '../../../../src/studio/casePanel.css';
import matchItemsCss from '../../../../src/studio/matchItems.css';
import tenBoardCss from '../../../../src/studio/tenBoard.css';
import counterItemsCss from '../../../../src/studio/counterItems.css';
import mapToolsCss from '../../../../src/studio/mapTools.css';
import studyProgressCss from '../../../../src/studio/studyProgress.css';
import laneCompareCss from '../../../../src/studio/laneCompare.css';
import deskCss from '../../../../src/studio/desk.css';
import readRetryCss from '../../../../src/studio/readRetry.css';
import directorCss from '../../../../src/studio/director.css';
import rolesCss from '../../../../src/studio/roles.css';
import inkPortraitCss from '../../../../src/studio/inkPortrait.css';
import inkGalleryCss from '../../../../src/studio/inkGallery.css';
import inkTrendsCss from '../../../../src/studio/inkTrends.css';
import frameComparisonCss from '../../../../src/studio/frameComparison.css';
import inkLessonCss from '../../../../src/studio/inkLesson.css';
import lessonCompareCss from '../../../../src/studio/lessonCompare.css';
import inkOverviewCss from '../../../../src/studio/inkOverview.css';
import inkHeroPickerCss from '../../../../src/agent/inkHeroPicker.css';
import inkReviewWaitingCss from '../../../../src/agent/inkReviewWaiting.css';
import deskNotesCss from '../../../../src/agent/deskNotes.css';
import inkEntryCss from '../../../../src/coach/inkEntry.css';
import communityCss from '../../../../src/community/community.css';
import statsCss from '../../../../src/stats/stats.css';
import studyCss from '../../../../src/study/study.css';
import studyFilmCss from '../../../../src/study/studyFilm.css';
import dshOverridesCss from './dsh-overrides.css';
import remoteInfo from '../typert.js';
import { TOOL_NAMES } from '../toolNames.js';
import { Dota2AiPanel, type PanelNavigationState, type PanelResume } from './Dota2AiPanel';
import { NavIcon, ToolCard } from './ToolCard';
import { en, es, ru, zh, type LocaleKey } from './locales';
import { createDshApiFetch, mountProfileSync, type Dota2AiClientRemote } from './transport';
import { mountPosterFonts } from './fonts';

export const inject = [
  'slots',
  'locale',
  'remote',
  'layout',
  'uiWorkspace',
  'sessions',
  'conversation',
];

const PANEL_ID = 'dota2ai';
// Every stylesheet a component of the app imports for itself: here those imports give text, not a style tag
// (src/utils/dshCss.test.ts holds this list to the app's own imports).
const COMBINED_CSS = [tokensCss, coachCss, cardsCss, heroCoachCss, agentCss, posterCss, posterHomeCss, patchCss, studioCss, deskCss, readRetryCss, directorCss, fieldCss, casePanelCss, matchItemsCss, tenBoardCss, counterItemsCss, mapToolsCss, studyProgressCss, laneCompareCss, rolesCss, inkPortraitCss, inkGalleryCss, inkTrendsCss, frameComparisonCss, inkOverviewCss, inkLessonCss, lessonCompareCss, deskNotesCss, inkHeroPickerCss, inkReviewWaitingCss, inkEntryCss, communityCss, statsCss, studyCss, studyFilmCss, pveCss, practiceCss, combatCss, mineCss, n5Css, dshOverridesCss].join('\n');

export async function apply(ctx: any): Promise<void> {
  const unmountRemote = await ctx.remote.$mount(remoteInfo);
  ctx.effect(() => unmountRemote);

  ctx.effect(() => ctx.locale.register('dota2ai', { zh, en, ru, es }));

  ctx.effect(() => {
    const tag = document.createElement('style');
    tag.dataset.plugin = 'dota2ai';
    tag.textContent = COMBINED_CSS;
    document.head.appendChild(tag);
    const unmountFonts = mountPosterFonts(document);

    return () => {
      tag.remove();
      unmountFonts();
    };
  });

  ctx.inject(['remote.dota2ai'], (scope: any) => {
    const remote = scope.remote.dota2ai as Dota2AiClientRemote;
    const t = scope.locale.bind('dota2ai') as (key: LocaleKey) => string;
    const resume: PanelResume = {};
    const navStore = createSnapshotStore<PanelNavigationState>({ path: '', revision: 0 });

    const openPath = (path: string, sessionId?: string, submitId?:string) => {
      const snap = navStore.getSnapshot();
      navStore.set({
        path,
        revision: snap.revision + 1,
        ...(submitId ? leaveIntent({kind:'match',id:submitId,question:''}) : {}),
        ...(sessionId ? { sessionId } : snap.sessionId ? { sessionId: snap.sessionId } : {}),
      });
      scope.layout.selectPanel(PANEL_ID);
    };

    const apiFetch = createDshApiFetch(remote);
    const disposeRuntime = configureDota2AiRuntime({
      surface: 'dsh',
      publicOrigin: 'https://dota2.ai',
      apiFetch,
      importLocalDem: typeof remote.importLocalDem === 'function'
        ? async (req, signal) => {
          const res = signal ? await remote.importLocalDem!(req, signal) : await remote.importLocalDem!(req);
          if (!res.ok) return { ok: false, reason: 'unavailable' };
          return res.value;
        }
        : undefined,
      onDiscussInHost: async ({ text }) => {
        const sessionId = navStore.getSnapshot().sessionId;
        if (sessionId) {
          const binding = scope.sessions?.binding?.(sessionId);
          if (binding && scope.conversation?.input?.requestDraftInitialization) {
            const res = scope.conversation.input.requestDraftInitialization(binding, {
              prompt: text,
              whenDraftExists: 'append',
            });
            if (res !== 'blocked') {
              scope.uiWorkspace.openSession(sessionId);
              return;
            }
          }
        }
        scope.uiWorkspace.startSession(undefined, { prompt: text, whenDraftExists: 'append' });
      },
    });

    let disposed = false;
    let disposeProfile = () => {};
    void mountProfileSync(remote).then((fn) => {
      if (disposed) fn();
      else disposeProfile = fn;
    });

    scope.effect(() => () => {
      disposed = true;
      resume.current = undefined;
      disposeProfile();
      disposeRuntime();
      clearAgentCaches();
    });

    scope.slots.inject('main', () =>
      scope.slots.register(
        {
          name: 'main',
          key: PANEL_ID,
          locale: 'dota2ai',
          inject: () => ({ hooks: { nav: navStore }, resume }),
        },
        Dota2AiPanel,
      ),
    );

    scope.slots.inject('sidebar.panellist', () =>
      scope.slots.register(
        {
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 20,
          locale: 'dota2ai',
          label: () => t('title'),
        },
        NavIcon,
      ),
    );

    for (const toolName of TOOL_NAMES) {
      scope.slots.inject('tool.call.toolview', () =>
        scope.slots.register(
          {
            name: 'tool.call.toolview',
            key: toolName,
            locale: 'dota2ai',
            inject: (sessionId: string) => ({
              openPath: (path: string, submitId?:string) => openPath(path, sessionId, submitId),
            }),
          },
          ToolCard,
        ),
      );
    }
  });
}
