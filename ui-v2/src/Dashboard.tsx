import { DpsChange } from './components/DpsChange.tsx';
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import { App as AntApp, Drawer, Modal } from 'antd';
import { CloseOutlined, CopyOutlined, DeleteOutlined, ImportOutlined, MenuUnfoldOutlined,
  RightOutlined, SettingOutlined, UploadOutlined } from '@ant-design/icons';
import { memberDetail, phaseBands, phaseLabel, selectedBoss, store, tickOf, toCovenants } from './api/engine.ts';
import type { PeakWindow, ScenarioSettings } from './api/engine.ts';
import { canImportScreenshot, MISSING_CV_ASSETS, prewarmBrowserCv, readClipboardImage, recognizeImage } from './api/cv.ts';
import { waitForBootAssets } from './boot.ts';
import type { BboxMark } from './components/ImageBoxes.tsx';
import { Tip, TooltipProvider } from './components/Tooltip.tsx';
import { MetricNumber } from './components/MetricNumber.tsx';
import { Segmented, useSlidingIndicator } from './components/Segmented.tsx';
import {
  IconArchive, IconCompareBars, IconPlus, IconRoster, IconSave,
  IconScan, IconShare, IconSidebar, IconSliders, IconSquad, IconWaveform,
} from './components/TacticalIcons.tsx';
import { AddToCompareDialog } from './components/compare/AddToCompareDialog.tsx';
import { evaluateOnce } from './compare/evaluate.ts';
import { rebuildSnapshot } from './compare/snapshot.ts';
import { COMPARE_MAX_SNAPSHOTS, loadSnapshots, removeSnapshot, renameSnapshot, reorderSnapshots, replaceSnapshot } from './compare/store.ts';
import type { CompareSnapshot } from './compare/types.ts';
import { confidenceTier } from './state/confidence.ts';
import { defaultCultivationNum, emptyDraft, emptyMember, fromCv, fromCvTeam, makeCovenant, memberLabels, mergePartialCvDraft, reserveSlotIds, updateDraftMembers } from './state/draft.ts';
import type { Draft, DraftBuff, DraftCovenant, DraftMember } from './state/draft.ts';
import { EquipmentCatalog, OperatorCatalog } from './Catalog.tsx';
import { BuffBoard } from './BuffBoard.tsx';
import { BuffDialog } from './BuffDialog.tsx';
import { BuffTemplatesDialog } from './BuffTemplatesDialog.tsx';
import { PotentialDialog } from './PotentialDialog.tsx';
import { CovenantBoard, CovenantCatalog } from './CovenantBoard.tsx';
import { EmptyLineup, ExpandedMemberCard, MemberCard, MemberEditor } from './LineupEditor.tsx';
import { applyOperatorPrefs, chooseOperator, defaultScenarioSettings, demoLineup, detachScreenshot, editMember, loadLocal, loadRecentGear, loadRecentOperators, selectableGear,
  selectableOperators, setMode, storeBossPreference, storeLocal, withBossPreference, withPotentialPreference } from './lineup.ts';
import type { Plan, RecentGear, RecentOperator } from './lineup.ts';
import { loadOperatorPrefs, loadTeamPotentialPref, saveOperatorPrefs, saveTeamPotentialPref, skillIndexOf, withOperatorPref } from './prefs.ts';
import type { OperatorPref, OperatorPrefs, TeamPotentialPref } from './prefs.ts';
import { ScenarioControls } from './ScenarioControls.tsx';
import { buildShareUrl, clearShareToken, decodeShare, encodeShare, readShareToken } from './share.ts';
import type { ScenarioFieldKey, ScenarioRelevance } from './ScenarioControls.tsx';
import { useLiveResult } from './useLiveResult.ts';
import { displayDps, PLAYBACK_SPEED, timeNumber } from './time-display.ts';
import type { TimeDisplay } from './time-display.ts';
import { BossAvatar, Insignia, ItemArt } from './visuals.tsx';
import { ScreenshotPreview } from './ScreenshotPreview.tsx';

type Popup = { kind: 'operator'; slotId?: string } | { kind: 'gear'; slotId: string; index: number }
  | { kind: 'covenant'; index?: number } | { kind: 'save' | 'screenshot' | 'buff' | 'potential' | 'templates' | 'notice' | 'compare' };

/** 顶部导航的真实页面：编队配置（含页内伤害分析）与伤害比较页互相切换。 */
type View = 'lineup' | 'compare';
const viewFromHash = (): View => (window.location.hash === '#compare' ? 'compare' : 'lineup');

/**
 * 编队配置的等价签名：忽略截图痕迹（bbox / 置信度 / 告警 / 来源）这类不影响结算的字段。
 * 用来判断「返回编辑」之后有没有真的改过，没改就不必回写快照。
 */
function configSignature(draft: Draft, settings: ScenarioSettings): string {
  return JSON.stringify([
    {
      members: draft.members.map(({ bbox: _bbox, confidence: _confidence, warnings: _warnings, origin: _origin, ...rest }) => rest),
      covenants: draft.covenants.map(({ bbox: _bbox, ...rest }) => rest),
      buffs: draft.buffs ?? [],
      covenantMode: draft.covenantMode,
      unassigned: draft.unassigned,
      potentialMode: draft.potentialMode,
      teamPotential: draft.teamPotential,
      teamCultivationTier: draft.teamCultivationTier,
    },
    settings,
  ]);
}

interface Screenshot {
  file: File;
  status: 'loading' | 'ready' | 'error';
  error?: string;
  reviewCovenants?: boolean;
}

interface MultiTeamEntry {
  index: number;
  label: string;
  draft: Draft;
  steadyDps: number | null;
  pending: boolean;
}

const usageNotice = {
  version: 1,
  title: '使用须知',
  summary: '计算器还在制作中，存在部分已知问题（如最小攻击间隔帧数），一切计算值仅供参考。',
  feedback: '如果发现哪里和实战对不上，欢迎反馈',
};
const usageNoticeKey = 'weishu.next.usage-notice';
// Changes to the version or the displayed text require a fresh acknowledgement.
const usageNoticeRevision = JSON.stringify(usageNotice);

const popupTitles = {
  operator: '选择干员', gear: '选择装备', covenant: '选择盟约', plans: '本地方案', save: '保存方案', screenshot: '截图识别预览',
  buff: '添加自定义 Buff', potential: '潜能与养成', templates: '常用模板', notice: usageNotice.title, compare: '加入伤害比较',
};
const popupWidths: Partial<Record<Popup['kind'], number>> = {
  screenshot: 1000, save: 440, potential: 560, templates: 620, notice: 460, compare: 580,
};
declare const __PROJECT_REPOSITORY_URL__: string;

/** 左栏宽度：默认宽就是「展开时」的复位宽度；上限随窗口宽度走。 */
const SIDE_DEFAULT_W = 320;
const SIDE_MIN_W = 260;
/** 拖到这个宽度以下（含从折叠态拖出的距离）就吸附折叠/展开。 */
const SIDE_SNAP_W = 168;
const sideMaxWidth = () => Math.min(600, Math.max(320, Math.round(window.innerWidth * 0.4)));

/** 界面偏好：读 / 写 localStorage（与方案数据同一命名空间，不参与分享）。 */
function readUiPref<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`weishu.next.${key}`);
    return raw === null ? fallback : JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
function writeUiPref(key: string, value: unknown) {
  try {
    localStorage.setItem(`weishu.next.${key}`, JSON.stringify(value));
  } catch {
    /* Storage may be unavailable. */
  }
}
const ResultView = memo(lazy(() => import('./components/ResultView.tsx').then((module) => ({ default: module.ResultView }))));
const MemberDetailPanel = memo(lazy(() => import('./components/MemberDetail.tsx').then((module) => ({ default: module.MemberDetailPanel }))));
const CompareView = lazy(() => import('./components/compare/CompareView.tsx'));
// DPS 统一格式：与 ResultView.tsx 导出的 fmt 保持同一份配置（千分位 + 固定 1 位小数）。
// 不从 ResultView 静态 import，避免把 lazy 拆分的报告 chunk 拉回主包。
const summaryNumber = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** 触发了这些字段对应覆盖率 / 攻速 / 层数假设的装备。按名字匹配，装备 id 与数据保持一致。 */
const coverageGear = {
  elementBurstCoverage: ['瓶装烈性反应'],
  abnormalCoverage: ['驱逐者警棍', '驱逐者防暴装备'],
  paralysisCoverage: ['电流维式重锤'],
} as const;

export default function Dashboard() {
  const { message, modal } = AntApp.useApp();
  const [draft, setDraft] = useState<Draft>(() => withPotentialPreference(emptyDraft(), loadTeamPotentialPref()));
  const [settings, setSettings] = useState<ScenarioSettings>(() => withBossPreference(defaultScenarioSettings()));
  const [view, setView] = useState<View>(viewFromHash);
  const [snapshots, setSnapshots] = useState<CompareSnapshot[]>(loadSnapshots);
  // 工作区当前对应哪张快照（比较页「返回编辑」设置）。回到比较页时按它决定回写哪一条。
  const [editingSnapshotId, setEditingSnapshotId] = useState<string | null>(null);
  const [syncingSnapshotId, setSyncingSnapshotId] = useState<string | null>(null);
  const syncGuard = useRef(false);
  // 「加入伤害比较」结算期间锁住弹窗关闭：中途关掉会把成功 / 失败提示一起丢掉。
  const [compareBusy, setCompareBusy] = useState(false);
  const [timeDisplay, setTimeDisplay] = useState<TimeDisplay>('frame');
  const [peakWindow, setPeakWindow] = useState<PeakWindow>(3);
  const [scenarioVersion, setScenarioVersion] = useState(0);
  const [scenarioOpen, setScenarioOpen] = useState(false);
  const [scenarioShowAll, setScenarioShowAll] = useState(false);
  const [popup, setPopup] = useState<Popup | null>(null);
  /** 当前在弹窗里编辑的上阵位；同一时间只编辑一个干员。 */
  const [editingSlotId, setEditingSlotId] = useState<string | null>(null);
  /** 当前在右侧抽屉查看伤害明细的上阵位。 */
  const [inspectSlotId, setInspectSlotId] = useState<string | null>(null);
  const [drawerWidth, setDrawerWidth] = useState<number>(640);
  const drawerResizeCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { drawerResizeCleanupRef.current?.(); }, []);
  const startDrawerResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    drawerResizeCleanupRef.current?.();
    const startX = event.clientX;
    const startWidth = drawerWidth;
    const onMove = (e: PointerEvent) => {
      const maxW = Math.max(460, Math.min(1160, window.innerWidth - 48));
      const next = Math.max(420, Math.min(maxW, startWidth + (startX - e.clientX)));
      setDrawerWidth(next);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      if (drawerResizeCleanupRef.current === cleanup) drawerResizeCleanupRef.current = null;
    };
    drawerResizeCleanupRef.current = cleanup;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };
  /** 干员卡密度：简版 = 现在的紧凑卡，展开 = 完整配装卡。 */
  const [cardsExpanded, setCardsExpanded] = useState(() => readUiPref('cardsExpanded', false));
  useEffect(() => { writeUiPref('cardsExpanded', cardsExpanded); }, [cardsExpanded]);
  const [rememberUsageNotice, setRememberUsageNotice] = useState(false);
  useEffect(() => {
    try { if (localStorage.getItem(usageNoticeKey) === usageNoticeRevision) return; } catch { /* Storage may be unavailable. */ }
    let active = true;
    void waitForBootAssets().then(() => {
      if (active) setPopup((current) => current ?? { kind: 'notice' });
    });
    return () => { active = false; };
  }, []);
  // 木桩/Boss 选择跨会话记忆；方案载入时也会更新偏好。
  useEffect(() => { storeBossPreference(settings.boss); }, [settings.boss]);
  // 潜能/养成配置也作为本机偏好保存；载入方案后同样记忆该方案的团队配置。
  useEffect(() => {
    const pref: TeamPotentialPref = {
      mode: draft.potentialMode ?? 'team',
      potential: draft.teamPotential ?? 0,
      cultivationTier: draft.teamCultivationTier ?? defaultCultivationNum(),
    };
    saveTeamPotentialPref(pref);
  }, [draft.potentialMode, draft.teamPotential, draft.teamCultivationTier]);
  const [recentOperators, setRecentOperators] = useState(loadRecentOperators);
  const [recentGear, setRecentGear] = useState(loadRecentGear);
  const [prefs, setPrefs] = useState<OperatorPrefs>(loadOperatorPrefs);
  const [plans, setPlans] = useState(() => loadLocal<Plan[]>('plans', []));
  const [planName, setPlanName] = useState('');
  const [screenshot, setScreenshot] = useState<Screenshot | null>(null);
  const [previewImage, setPreviewImage] = useState<{ file: File; url: string }>();
  const [multiTeams, setMultiTeams] = useState<MultiTeamEntry[] | null>(null);
  const [activeTeamIndex, setActiveTeamIndex] = useState(0);
  const [multiSessionId, setMultiSessionId] = useState(0);
  const multiTeamsRef = useRef<MultiTeamEntry[] | null>(null);
  multiTeamsRef.current = multiTeams;
  const multiEvalRunRef = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [activeMark, setActiveMark] = useState<string | null>(null);
  const [hidden, setHidden] = useState(() => new Set<string>());
  const input = useRef<HTMLInputElement>(null);
  const importRequest = useRef<AbortController | null>(null);
  const shareApplied = useRef(false);
  // 打开分享链接时一次性载入配置；随后清掉 URL 里的 token，避免刷新重复覆盖。
  useEffect(() => {
    if (shareApplied.current) return;
    shareApplied.current = true;
    const token = readShareToken();
    if (!token) return;
    void (async () => {
      try {
        const shared = await decodeShare(token);
        replaceWorkspace(shared.draft, shared.settings);
        message.success('已载入分享的配置');
      } catch {
        message.error('分享链接无效或已损坏');
      } finally {
        clearShareToken();
      }
    })();
  }, []);
  // 浏览器前进 / 后退：URL 里的 hash 变了就跟着切页。页内「查看伤害分析」也会改 hash，
  // 但那只会得到 lineup，不会触发切页。
  useEffect(() => {
    const sync = () => setView((current) => {
      const next = viewFromHash();
      return current === next ? current : next;
    });
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('popstate', sync);
    };
  }, []);
  // 切页后回到顶部；回到编队配置且 hash 指着 #analysis 时滚到页内伤害分析。
  const viewMounted = useRef(false);
  useEffect(() => {
    if (!viewMounted.current) { viewMounted.current = true; return; }
    if (view === 'lineup' && window.location.hash === '#analysis') {
      document.getElementById('analysis')?.scrollIntoView({ block: 'start' });
      return;
    }
    mainPaneRef.current?.scrollTo({ top: 0 });
  }, [view]);
  /** 真正的页面切换：换 hash（pushState 不触发 hashchange）并切 state。?s= 分享参数原样保留。 */
  function goView(next: View) {
    if (next === view) return;
    const hash = next === 'compare' ? '#compare' : '#workspace';
    if (window.location.hash !== hash) window.history.pushState(null, '', hash);
    setView(next);
  }
  const covenantStates = useMemo(() => toCovenants(draft), [draft]);
  const memberLabelMap = useMemo(() => memberLabels(draft.members), [draft.members]);
  const editingMember = editingSlotId ? draft.members.find((member) => member.slotId === editingSlotId) : undefined;
  // 移除 / 清空 / 载入其它方案后，编辑弹窗不能停在一个不存在的上阵位。
  useEffect(() => {
    if (editingSlotId && !draft.members.some((member) => member.slotId === editingSlotId)) setEditingSlotId(null);
  }, [draft.members, editingSlotId]);
  const live = useLiveResult(draft, settings);
  const selectedCount = draft.members.filter((member) => member.operatorId).length;
  const bossSelection = selectedBoss(settings);
  const targetName = bossSelection?.boss.name ?? (settings.phase === 'boss' ? '自定义木桩' : '道中木桩');
  const showUrsus = covenantStates.some((c) => c.id === 'ursusShip' && c.active);
  // 有效人数 = 激活档位的调和人数（activationCount）；缺省时退回 contributors。
  const effectiveCount = (state: { activationCount?: number; contributors: number }) => state.activationCount ?? state.contributors;
  const showSteadfast = covenantStates.some((c) => c.id === 'steadShip' && c.active && effectiveCount(c) >= 3);
  // 哪些假设参数会真正影响结算：来自装备、盟约或莱塔尼亚 6 人阵容。
  const scenarioRelevance = useMemo(() => {
    const worn = new Set(draft.members.flatMap((member) => member.equipment.map((item) => store.getEquipment(item.itemId)?.name)));
    const lethania6 = covenantStates.some((c) => c.id === 'lethaniaShip' && c.active && effectiveCount(c) >= 6);
    return {
      ...Object.fromEntries(Object.entries(coverageGear).map(([key, names]) => [key, names.some((name) => worn.has(name))])),
      lethania6Aspd: lethania6,
      kazimierzExtraDeployments: covenantStates.some((c) => c.id === 'kazimierzShip' && c.active),
      terminalHammer: draft.members.some((member) => member.equipment.some((item) => item.itemId === 'gear_终极维式重锤')),
      ursusKills: showUrsus,
      ursusStacksPerKill: showUrsus,
      steadfastUptime: showSteadfast,
      indomKnockoutInterval: covenantStates.some((c) =>
        c.id === 'indomShip' && c.active && effectiveCount(c) >= 3),
    } as ScenarioRelevance;
  }, [draft.members, covenantStates, showUrsus, showSteadfast]);
  const result = live.snapshot?.result;
  const memberDps = useMemo(() => new Map(
    result?.members.filter(({ slotId, operatorId }) =>
      draft.members.some(m => m.slotId === slotId && m.operatorId === operatorId)
    ).map(({ slotId, report }) => [slotId, report.sampling?.member.steadyDps ?? report.metrics.steadyDps] as const)
  ), [draft.members, result]);
  const peak = result?.totals.peaks.find(({ seconds }) => seconds === peakWindow);
  const screenshotFile = screenshot?.file;
  const screenshotUrl = previewImage && previewImage.file === screenshotFile ? previewImage.url : null;
  const reportSettings = live.snapshot?.settings ?? settings;
  const bands = useMemo(() => phaseBands(reportSettings), [reportSettings]);

  // 从比较页「返回编辑」（或经编队配置绕一圈）改完再回到比较页：
  // 用当前工作区重算那张快照并原位写回。配置没变就不动。
  useEffect(() => {
    if (view !== 'compare' || !editingSnapshotId || syncGuard.current) return;
    const existing = snapshots.find((item) => item.id === editingSnapshotId);
    if (!existing) return;
    if (configSignature(draft, settings) === configSignature(existing.draft, existing.settings)) return;
    syncGuard.current = true;
    setSyncingSnapshotId(existing.id);
    void (async () => {
      try {
        // 工作区的改动通常已经在后台算好了，直接复用；否则做一次一次性求值。
        const fresh = live.snapshot && live.snapshot.draft === draft && live.snapshot.settings === settings
          ? live.snapshot.result
          : undefined;
        const result = fresh ?? await evaluateOnce(draft, settings);
        const rebuilt = rebuildSnapshot(existing, { draft, settings, result });
        if (!rebuilt) {
          message.warning(`「${existing.label}」的主C已不在当前编队，快照未更新`);
          return;
        }
        setSnapshots(replaceSnapshot(rebuilt));
      } catch (error) {
        message.error(`更新「${existing.label}」失败：${error instanceof Error ? error.message : String(error)}`);
      } finally {
        setSyncingSnapshotId(null);
        syncGuard.current = false;
      }
    })();
  }, [view, editingSnapshotId, draft, settings, snapshots, live.snapshot, message]);

  useEffect(() => {
    if (!screenshotFile) { setPreviewImage(undefined); return; }
    const url = URL.createObjectURL(screenshotFile);
    setPreviewImage({ file: screenshotFile, url });
    return () => URL.revokeObjectURL(url);
  }, [screenshotFile]);
  useEffect(() => () => importRequest.current?.abort(), []);
  useEffect(() => {
    // CV 预热是刻意保留的：回访用户提前准备识别运行时。
    // 但必须等干员/装备/盟约图集 decode 后再开始，避免和首屏贴图抢带宽。
    let idle: number | undefined;
    let timer: number | undefined;
    let started = false;
    let cancelled = false;
    const warm = () => {
      if (started) return;
      started = true;
      prewarmBrowserCv(true);
    };
    const schedule = () => {
      idle = window.requestIdleCallback?.(warm, { timeout: 2500 });
      if (idle === undefined) timer = window.setTimeout(warm, 1200);
    };
    void waitForBootAssets().then(() => {
      if (!cancelled) schedule();
    });
    return () => {
      cancelled = true;
      if (idle !== undefined) window.cancelIdleCallback(idle);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    if (screenshot?.reviewCovenants) document.getElementById('covenants')?.scrollIntoView({ block: 'start' });
  }, [screenshot]);
  const clearMultiTeams = useCallback(() => {
    multiEvalRunRef.current += 1;
    setMultiTeams(null);
    setActiveTeamIndex(0);
    setMultiSessionId(0);
  }, []);

  const selectMultiTeam = useCallback((idx: number) => {
    const current = multiTeamsRef.current;
    if (!current || idx === activeTeamIndex || !current[idx]) return;
    const target = current[idx]!;
    setActiveTeamIndex(idx);
    setDraft(target.draft);
    setEditingSlotId(null);
    setInspectSlotId(null);
    setActiveMark(null);
    setHidden(new Set());
  }, [activeTeamIndex]);

  useEffect(() => {
    if (!multiTeamsRef.current) return;
    const freshResult = live.snapshot && live.snapshot.draft === draft && live.snapshot.settings === settings
      ? live.snapshot.result
      : undefined;
    const nextDps = selectedCount === 0
      ? 0
      : freshResult
        ? freshResult.totals.steadyDps
        : undefined;
    const nextPending = selectedCount > 0 && live.pending;
    setMultiTeams((current) => {
      if (!current || !current[activeTeamIndex]) return current;
      const entry = current[activeTeamIndex]!;
      const resolvedDps = nextDps !== undefined ? nextDps : entry.steadyDps;
      if (entry.draft === draft && entry.steadyDps === resolvedDps && entry.pending === nextPending) return current;
      return current.map((item, idx) =>
        idx === activeTeamIndex
          ? { ...item, draft, steadyDps: resolvedDps, pending: nextPending }
          : item,
      );
    });
  }, [activeTeamIndex, draft, live.pending, live.snapshot, selectedCount, settings]);

  useEffect(() => {
    if (multiSessionId === 0) return;
    const currentTeams = multiTeamsRef.current;
    if (!currentTeams || currentTeams.length === 0) return;
    const runId = ++multiEvalRunRef.current;
    setMultiTeams((prev) => prev
      ? prev.map((entry, idx) => {
          if (idx === activeTeamIndex) return entry;
          const hasOps = entry.draft.members.some((m) => Boolean(m.operatorId));
          return hasOps ? { ...entry, pending: true } : { ...entry, steadyDps: 0, pending: false };
        })
      : prev,
    );
    void (async () => {
      for (let idx = 0; idx < currentTeams.length; idx++) {
        if (runId !== multiEvalRunRef.current) return;
        if (idx === activeTeamIndex) continue;
        const entry = multiTeamsRef.current?.[idx];
        if (!entry) continue;
        const hasOps = entry.draft.members.some((m) => Boolean(m.operatorId));
        if (!hasOps) continue;
        try {
          const evaluated = await evaluateOnce(entry.draft, settings);
          if (runId !== multiEvalRunRef.current) return;
          setMultiTeams((prev) => prev
            ? prev.map((item, i) => (i === idx ? { ...item, steadyDps: evaluated.totals.steadyDps, pending: false } : item))
            : prev,
          );
        } catch {
          if (runId !== multiEvalRunRef.current) return;
          setMultiTeams((prev) => prev
            ? prev.map((item, i) => (i === idx ? { ...item, steadyDps: null, pending: false } : item))
            : prev,
          );
        }
      }
    })();
    return () => { multiEvalRunRef.current += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [multiSessionId, settings]);

  const importImage = useCallback(async (image: File) => {
    importRequest.current?.abort();
    const controller = new AbortController();
    importRequest.current = controller;
    const preview = { file: image };
    setScreenshot({ ...preview, status: 'loading' });
    setActiveMark(null);
    try {
      const response = await recognizeImage(image, { scene: 'auto', signal: controller.signal });
      if (controller.signal.aborted) return;
      if (response.teams && response.teams.length > 1) {
        const teamPref = loadTeamPotentialPref();
        const entries: MultiTeamEntry[] = response.teams.map((team) => {
          const teamDraft = applyOperatorPrefs(withPotentialPreference(fromCvTeam(response, team), teamPref), prefs);
          const hasOps = teamDraft.members.some((member) => Boolean(member.operatorId));
          return {
            index: team.index,
            label: `${team.index}队`,
            draft: teamDraft,
            steadyDps: hasOps ? null : 0,
            pending: hasOps,
          };
        });
        setMultiTeams(entries);
        setActiveTeamIndex(0);
        setMultiSessionId((value) => value + 1);
        setDraft(entries[0]!.draft);
        setHidden(new Set());
        setEditingSlotId(null);
        setInspectSlotId(null);
        setScreenshot({ ...preview, status: 'ready', reviewCovenants: false });
        message.info(`已识别多人战报（共 ${entries.length} 队）；观战面板不含装备与精锐标记，已按默认配置估算，可点击上方队伍切换。`);
        return;
      }
      clearMultiTeams();
      // 截图只提供能读出的配置，其余干员配置可从本地偏好恢复。
      const next = applyOperatorPrefs(withPotentialPreference(fromCv(response), loadTeamPotentialPref()), prefs);
      const hasMembers = next.members.length > 0;
      const hasOperators = next.members.some((member) => Boolean(member.operatorId));
      const hasCovenants = next.covenants.some((covenant) => Boolean(covenant.id));
      const reviewCovenants = hasMembers !== hasCovenants;
      setDraft((current) => reviewCovenants ? mergePartialCvDraft(current, next, hasMembers ? 'members' : 'covenants') : next);
      if (hasMembers || !hasCovenants) setHidden(new Set());
      setScreenshot({ ...preview, status: 'ready', reviewCovenants });
      const isBattle = response.cards.some((card) => card.state_evidence?.source === 'battle_sprite');
      const hasBattleGold = response.cards.some(
        (card) => card.state_evidence?.source === 'battle_sprite' && card.state !== null,
      );
      if (!hasOperators) {
        message.warning(hasMembers ? '检测到干员位置但置信度不足，请在列表中手动选择。' : '未识别到干员，可从干员库手动补充。');
      } else if (isBattle) {
        message.info(hasBattleGold
          ? '战斗截图不含等阶标记，精锐状态已按金光推定，请按需核对。'
          : '战斗截图不含精锐与等阶标记，已默认按精锐填入，请按需核对。');
      } else if (response.scene === 'web_report' && next.members.some((member) => member.equipment.length > 0)) {
        message.info('网页战报不显示装备金色品质，请按需手动切换金装。');
      }
    } catch (error) {
      if (!controller.signal.aborted) setScreenshot({ ...preview, status: 'error', error: error instanceof Error ? error.message : String(error) });
    }
  }, [clearMultiTeams, message, prefs]);

  useEffect(() => {
    function paste(event: ClipboardEvent) {
      if (!canImportScreenshot()) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.matches('input, textarea') || target.isContentEditable)) return;
      const file = Array.from(event.clipboardData?.items ?? []).find((item) => item.type.startsWith('image/'))?.getAsFile();
      if (file) { event.preventDefault(); void importImage(file); }
    }
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  }, [importImage]);

  async function pasteImage() {
    try {
      const image = await readClipboardImage();
      if (image) await importImage(image);
      else message.info('剪贴板中没有图片。');
    } catch {
      message.error('读取剪贴板失败。可直接按 Ctrl+V 粘贴截图。');
    }
  }

  /**
   * 载入一份完整配置到工作区。`linkId` 非空表示这份配置来自某张比较快照，
   * 之后回到比较页会用当前工作区把那张快照重算回写；其它入口（方案 / 分享 / 演示 / 清空）
   * 传 null，断开这条联系。
   */
  function replaceWorkspace(next: Draft, config: ScenarioSettings, linkId: string | null = null) {
    importRequest.current?.abort();
    clearMultiTeams();
    // 载入的成员自带 slot_N 编号，把自增计数推到它们之后，避免新加成员撞 id。
    reserveSlotIds(next.members);
    setScreenshot(null);
    setActiveMark(null);
    setHidden(new Set());
    setDraft(next);
    setSettings(config);
    setScenarioVersion((value) => value + 1);
    // 换编队 / 清空 / 载入方案时，「展开全部」复位。
    setScenarioShowAll(false);
    setEditingSnapshotId(linkId);
    setEditingSlotId(null);
    setPopup(null);
  }

  /**
   * 比较页「返回编辑」：把快照里的完整配置原样载回工作区
   * （潜能、干员、装备、Buff、Boss、假设参数全部保留），再切回编队配置。
   * 深拷贝一份，避免之后在页面上改配置时改到快照。
   * slotId 保持不变——回到比较页时要靠它把工作区和快照对上。
   */
  function editSnapshot(snapshot: CompareSnapshot) {
    replaceWorkspace(structuredClone(snapshot.draft), structuredClone(snapshot.settings), snapshot.id);
    goView('lineup');
    message.success(`已载入「${snapshot.label}」的编队配置`);
  }

  function rememberGear({ itemId, grade }: RecentGear) {
    if (!selectableGear.has(itemId)) return;
    const next = [{ itemId, grade }, ...recentGear.filter((used) => used.itemId !== itemId || used.grade !== grade)].slice(0, 12);
    setRecentGear(next);
    try { storeLocal('equipment', next); } catch { /* Recent selections remain available in the session. */ }
  }

  function rememberOperator(item: RecentOperator) {
    if (!selectableOperators.some(({ id }) => id === item.operatorId)) return;
    const next = [item, ...recentOperators.filter((used) => used.operatorId !== item.operatorId || used.grade !== item.grade)].slice(0, 8);
    setRecentOperators(next);
    try { storeLocal('operators', next); } catch { /* Recent selections remain available in the session. */ }
  }

  function selectOperator(id: string, grade: 1 | 2, slotId?: string) {
    const state = grade === 2 ? 'golden' : 'normal';
    // 手动选人时套用该干员的本地偏好。
    const pref = prefs[id];
    const added = slotId ? undefined : chooseOperator(emptyMember(), id, state, pref);
    setDraft((current) => ({ ...current, members: added ? [...current.members, added]
      : current.members.map((member) => member.slotId === slotId ? chooseOperator(member, id, state, pref) : member) }));
    rememberOperator({ operatorId: id, grade });
    setPopup(null);
  }

  function patchMember(slotId: string, patch: Partial<DraftMember>) {
    const current = draft.members.find((member) => member.slotId === slotId);
    const operatorId = patch.state ? current?.operatorId : null;
    if (operatorId) rememberOperator({ operatorId, grade: patch.state === 'golden' ? 2 : 1 });
    // 只保存用户显式修改的字段。
    const target = current?.operatorId;
    if (target) {
      const prefPatch: OperatorPref = {};
      if (patch.activeSkill !== undefined && patch.activeSkill !== null) {
        const index = skillIndexOf(patch.activeSkill);
        if (index) prefPatch.skill = index;
      }
      if (patch.moduleStage !== undefined) prefPatch.moduleStage = patch.moduleStage;
      // 记住用户选了哪个模组（'' = 显式「无模组」）。modules 只在模组下拉里改变。
      if (patch.modules !== undefined) prefPatch.moduleId = patch.modules[0] ?? '';
      if (patch.potential !== undefined) prefPatch.potential = patch.potential;
      if (patch.cultivationTier !== undefined) prefPatch.cultivationTier = patch.cultivationTier;
      if (patch.params !== undefined) prefPatch.params = patch.params;
      if (Object.keys(prefPatch).length) {
        const next = withOperatorPref(prefs, target, prefPatch);
        setPrefs(next);
        saveOperatorPrefs(next);
      }
    }
    setDraft((current) => updateDraftMembers(current, current.members.map((member) => {
      if (member.slotId !== slotId) return member;
      // 带上本地偏好：普通→金 / 改等阶时才能恢复用户选过的模组档与技能。
      const pref = member.operatorId ? prefs[member.operatorId] : undefined;
      return editMember(member, patch, pref);
    })));
  }

  function removeMember(slotId: string) {
    const member = draft.members.find((item) => item.slotId === slotId);
    if (!member) return;
    const name = (member.operatorId ? store.getOperator(member.operatorId)?.name : undefined)
      ?? member.operatorName ?? '该干员';
    modal.confirm({
      title: `移除「${name}」？`,
      content: '移除后该干员会从当前编队中删除。',
      okText: '移除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () => {
        setEditingSlotId((current) => current === slotId ? null : current);
        setDraft((current) => updateDraftMembers(current, current.members.filter((item) => item.slotId !== slotId)));
      },
    });
  }

  function changeGear(slotId: string, index: number, itemId: string | null, grade: 1 | 2) {
    const definition = itemId ? store.getEquipment(itemId) : undefined;
    // 单档装备没有进阶；把 UI 残留的 grade:2 收回 1。
    const nextGrade = definition && !store.equipmentHasGrade(definition, grade) ? 1 : grade;
    setDraft((current) => ({ ...current, members: current.members.map((member) => {
      if (member.slotId !== slotId) return member;
      const equipment = [...member.equipment];
      const confidence = equipment.map((_, i) => member.equipmentConfidence[i] ?? 0);
      if (itemId) {
        if (equipment[index]?.itemId !== itemId) confidence[index] = 0;
        equipment[index] = { itemId, grade: nextGrade, source: equipment[index]?.source ?? 'slot' };
      } else {
        equipment.splice(index, 1);
        confidence.splice(index, 1);
      }
      return { ...member, equipment, equipmentConfidence: confidence };
    }) }));
    if (itemId) rememberGear({ itemId, grade: nextGrade });
    setPopup(null);
  }

  function editCovenant(row: DraftCovenant, index: number) {
    setDraft((current) => ({ ...current, covenants: index < 0 ? [...current.covenants, row]
      : current.covenants.map((existing, i) => i === index ? row : existing) }));
  }

  function addBuff(buff: DraftBuff) {
    setDraft((current) => ({ ...current, buffs: [...(current.buffs ?? []), buff] }));
    setPopup(null);
  }

  /** 应用常用模版：追加一批新缓冲（模版已生成新 id），不替换现有 buff。 */
  function appendBuffs(buffs: DraftBuff[]) {
    if (!buffs.length) return;
    setDraft((current) => ({ ...current, buffs: [...(current.buffs ?? []), ...buffs] }));
  }

  function editBuff(row: DraftBuff, index: number) {
    setDraft((current) => ({ ...current,
      buffs: (current.buffs ?? []).map((existing, i) => i === index ? row : existing) }));
  }

  function removeBuff(index: number) {
    setDraft((current) => ({ ...current, buffs: (current.buffs ?? []).filter((_, i) => i !== index) }));
  }

  function clearBuffs() {
    if (!(draft.buffs ?? []).length) return;
    modal.confirm({
      title: '清空全部自定义 Buff？',
      content: '会移除当前所有自定义 Buff，此操作不可撤销。',
      okText: '清空',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () => setDraft((current) => ({ ...current, buffs: [] })),
    });
  }

  function selectCovenant(id: string, index?: number) {    setDraft((current) => {
      const previous = index === undefined ? undefined : current.covenants[index];
      if (previous?.id === id || current.covenants.some((row) => row.id === id)) return current;
      const row = { ...makeCovenant(id, previous?.stacks ?? 0, true, 1), bbox: previous?.bbox ?? null };
      return { ...current, covenants: index === undefined ? [...current.covenants, row]
        : current.covenants.map((value, i) => i === index ? row : value) };
    });
    setPopup(null);
  }

  function savePlan(name: string) {
    if (!name.trim()) return;
    const next = [{ id: crypto.randomUUID(), name: name.trim(), created: Date.now(), draft: detachScreenshot(draft), settings }, ...plans];
    try {
      storeLocal('plans', next);
      setPlans(next);
      setPopup(null);
      message.success('方案已保存');
    } catch { message.error('保存失败。请检查浏览器存储设置或可用空间。'); }
  }

  async function sharePlan() {
    try {
      const token = await encodeShare({ draft: detachScreenshot(draft), settings });
      const url = buildShareUrl(token);
      try {
        await navigator.clipboard.writeText(url);
        message.success({ key: 'share-link', content: '分享链接已复制到剪贴板',
          duration: window.matchMedia('(max-width: 768px)').matches ? 1.4 : 3 });
      } catch {
        modal.info({ title: '分享链接', width: 560, content: (
          <input className="ctl" readOnly autoFocus value={url} style={{ width: '100%' }}
            onFocus={(event) => event.currentTarget.select()} />
        ) });
      }
    } catch {
      message.error('生成分享链接失败');
    }
  }

  function deletePlan(id: string) {
    const next = plans.filter((plan) => plan.id !== id);
    try { storeLocal('plans', next); setPlans(next); }
    catch { message.error('删除失败。请检查浏览器存储设置。'); }
  }

  function showCatalog() {
    setPopup({ kind: 'operator' });
  }

  const toggleHidden = useCallback((id: string) => {
    setHidden((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const modalMember = popup && 'slotId' in popup ? draft.members.find((member) => member.slotId === popup.slotId) : undefined;
  const marks = useMemo<BboxMark[]>(() => [
    ...draft.members.flatMap((member) => member.bbox ? [{ key: `member-${member.slotId}`, kind: 'card' as const, box: member.bbox,
      label: member.operatorName ?? '待核对干员', tier: confidenceTier(member.operatorId, member.confidence) }] : []),
    ...draft.covenants.flatMap((row, i) => row.bbox ? [{ key: `cov-${i}`, kind: 'covenant' as const, box: row.bbox,
      label: row.name || '待核对盟约', tier: 'ok' as const }] : []),
  ], [draft]);

  const screenshotEnabled = canImportScreenshot();
  // 主列是独立滚动容器（左栏也是），所有「回到顶部」都滚这个容器。
  const mainPaneRef = useRef<HTMLElement>(null);
  const scrollMainTop = () => mainPaneRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  // 左栏：宽度可拖、可折叠；本地方案默认折叠。三项都存本机偏好。
  const [sideWidth, setSideWidth] = useState(() => Math.min(sideMaxWidth(), Math.max(SIDE_MIN_W, readUiPref('sideWidth', SIDE_DEFAULT_W))));
  const [sideCollapsed, setSideCollapsed] = useState(() => readUiPref('sideCollapsed', false));
  const [plansOpen, setPlansOpen] = useState(() => readUiPref('plansOpen', false));
  const syncInert = (inert: boolean) => (el: HTMLDivElement | null) => {
    if (!el) return;
    if (inert) el.setAttribute('inert', '');
    else el.removeAttribute('inert');
  };
  // 手机端左栏是侧滑抽屉，桌面端不生效（按钮由 CSS 隐藏）。
  const [sideDrawerOpen, setSideDrawerOpen] = useState(false);
  useEffect(() => { writeUiPref('sideWidth', sideWidth); }, [sideWidth]);
  useEffect(() => { writeUiPref('sideCollapsed', sideCollapsed); }, [sideCollapsed]);
  useEffect(() => { writeUiPref('plansOpen', plansOpen); }, [plansOpen]);
  useEffect(() => {
    if (!sideDrawerOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setSideDrawerOpen(false); };
    const media = window.matchMedia('(max-width: 1000px)');
    const onChange = () => { if (!media.matches) setSideDrawerOpen(false); };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    media.addEventListener('change', onChange);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKey);
      media.removeEventListener('change', onChange);
    };
  }, [sideDrawerOpen]);
  useEffect(() => { if (view !== 'lineup') setSideDrawerOpen(false); }, [view]);
  // 窗口变窄时把左栏收回到可用范围内。
  useEffect(() => {
    const onResize = () => setSideWidth((width) => Math.min(sideMaxWidth(), width));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  /** 收起 / 展开：展开时恢复默认宽度，避免停在拖动留下的窄宽度上。 */
  const toggleSide = () => {
    if (sideCollapsed) { setSideWidth(SIDE_DEFAULT_W); setSideCollapsed(false); }
    else setSideCollapsed(true);
  };
  /** 工具条里的分区入口：展开左栏并滚到对应区块。 */
  const jumpSide = (id: string) => {
    if (sideCollapsed) setSideWidth(SIDE_DEFAULT_W);
    setSideCollapsed(false);
    if (id === 'side-plans') setPlansOpen(true);
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  };
  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sideCollapsed ? 0 : sideWidth;
    const max = sideMaxWidth();
    document.body.classList.add('is-resizing');
    const move = (moveEvent: PointerEvent) => {
      const raw = startWidth + moveEvent.clientX - startX;
      // 磁性吸附：拖近就当场收/展。折叠态从这里往右拖 = 反向吸附展开。
      if (raw < SIDE_SNAP_W) setSideCollapsed(true);
      else { setSideCollapsed(false); setSideWidth(Math.min(max, raw)); }
    };
    const stop = () => {
      document.body.classList.remove('is-resizing');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      // 松手后夹到可用区间（折叠态不动宽度，保留给下次展开）。
      setSideWidth((width) => Math.min(max, Math.max(SIDE_MIN_W, width)));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  };
  const resetSideWidth = () => { setSideCollapsed(false); setSideWidth(SIDE_DEFAULT_W); };
  const topNavRef = useRef<HTMLElement>(null);
  const topNavSlider = useSlidingIndicator(topNavRef, 'a[aria-current="page"]', 14);
  const compareLocked = compareBusy && popup?.kind === 'compare';
  return <TooltipProvider>
    <div className="app-shell">
    <header className="topbar"><div className="topbar-inner">
      <a className="brand" href="#workspace" onClick={(event) => {
        event.preventDefault();
        if (view === 'lineup') scrollMainTop();
        else goView('lineup');
      }}><Insignia /><strong>卫戍计算器</strong></a>
      <nav aria-label="顶部导航" ref={topNavRef} className="has-nav-slider">
        {topNavSlider.style && <span className="nav-slider" aria-hidden="true"
          data-animated={topNavSlider.animated || undefined}
          style={{ width: topNavSlider.style.width, transform: topNavSlider.style.transform }} />}
        <a href="#workspace" className="nav-main" aria-current={view === 'lineup' ? 'page' : undefined}
          onClick={(event) => {
            event.preventDefault();
            if (view === 'lineup') scrollMainTop();
            else goView('lineup');
          }}><IconSquad /> 编队配置</a>
        <a href="#compare" className="nav-compare" aria-current={view === 'compare' ? 'page' : undefined}
          onClick={(event) => { event.preventDefault(); goView('compare'); }}><IconCompareBars /> 伤害比较
          {snapshots.length > 0 && <span className="count nav-count">{snapshots.length}</span>}</a>
      </nav>
      <div className="topbar-actions">
        {view === 'lineup' && <button type="button" className="icon-control round mobile-side-toggle"
          title="资料与工具" aria-label="打开资料与工具" aria-expanded={sideDrawerOpen}
          onClick={() => setSideDrawerOpen(true)}><MenuUnfoldOutlined /></button>}
        <button type="button" className="icon-control round" title="复制包含全部干员、装备与场景配置的链接" aria-label="分享链接"
          disabled={!draft.members.length && !draft.covenants.length && !(draft.buffs ?? []).length} onClick={() => void sharePlan()}>
          <IconShare /></button>
      </div>
    </div></header>

    {view === 'compare'
      ? <div className="pane pane-compare">
        <Suspense fallback={<main className="compare-page"><p className="cmp-loading" role="status">正在加载伤害比较…</p></main>}>
        <CompareView snapshots={snapshots} syncingId={syncingSnapshotId}
          onBack={() => goView('lineup')} onEdit={editSnapshot}
          onRename={(id, label) => setSnapshots(renameSnapshot(id, label))}
          onReorder={(order) => setSnapshots(reorderSnapshots(order))}
          onRemove={(id) => {
            setSnapshots(removeSnapshot(id));
            setEditingSnapshotId((current) => (current === id ? null : current));
          }} />
      </Suspense>
      </div>
      : <div className="shell" data-collapsed={sideCollapsed || undefined}
        data-side-open={sideDrawerOpen || undefined}
        style={{ '--side-w': `${sideWidth}px` } as CSSProperties}>
      <nav className="side-rail" aria-label="左栏工具">
        <button type="button" className="rail-btn" aria-label={sideCollapsed ? '展开左栏' : '收起左栏'}
          title={sideCollapsed ? '展开左栏' : '收起左栏'} aria-pressed={!sideCollapsed}
          onClick={toggleSide}>
          <IconSidebar collapsed={sideCollapsed} />
        </button>
        <span className="rail-sep" aria-hidden="true" />
        <button type="button" className="rail-btn" aria-label="导入截图" title="导入截图" onClick={() => jumpSide('side-import')}><IconScan /></button>
        <button type="button" className="rail-btn" aria-label="本地方案" title="本地方案" onClick={() => jumpSide('side-plans')}><IconArchive /></button>
        <button type="button" className="rail-btn" aria-label="干员库" title="干员库" onClick={() => jumpSide('side-catalog')}><IconRoster /></button>
      </nav>

      <div className="side-resizer" role="separator" aria-orientation="vertical" aria-label="调整左栏宽度" title="拖动调整宽度，双击复位"
        onPointerDown={startResize} onDoubleClick={resetSideWidth} />

      <div className="side-backdrop" aria-hidden="true" onClick={() => setSideDrawerOpen(false)} />

      <aside className="side-left" aria-label="资料与工具">
        <div className="side-drawer-head">
          <strong>资料与工具</strong>
          <button type="button" className="icon-control" aria-label="关闭左栏" onClick={() => setSideDrawerOpen(false)}>
            <CloseOutlined />
          </button>
        </div>
        <section className="side-section" id="side-import" aria-label="导入截图">
          <section className="import-block" data-drag={dragging}
            onPointerEnter={() => prewarmBrowserCv()} onFocusCapture={() => prewarmBrowserCv()}
            onDragEnter={(event) => { if (event.dataTransfer.types.includes('Files')) prewarmBrowserCv(); }}
            onDragOver={(event) => {
            if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); if (screenshotEnabled) setDragging(true); }
          }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
            onDrop={(event) => {
              event.preventDefault(); setDragging(false);
              const image = Array.from(event.dataTransfer.files).find((file) => file.type.startsWith('image/'));
              if (image && screenshotEnabled) void importImage(image);
            }}>
            <input hidden type="file" ref={input} accept="image/*" onChange={(event) => {
              const image = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (image) void importImage(image);
            }} />
            <button type="button" className="import-thumb" aria-label={screenshot ? '预览识别截图' : '选择截图文件'} disabled={!screenshotEnabled && !screenshot}
              onClick={() => screenshot ? setPopup({ kind: 'screenshot' }) : input.current?.click()}>
              {screenshotUrl ? <img src={screenshotUrl} alt="" /> : <IconScan />}
            </button>
            <div className="import-label"><strong>战报截图</strong><span role="status" title={screenshotEnabled ? screenshot?.error : MISSING_CV_ASSETS}
              data-error={screenshot?.status === 'error'}>{!screenshotEnabled ? '识别资源缺失' : !screenshot ? '拖入图片或 Ctrl+V' : screenshot.status === 'ready' ? '已识别 · 点击缩略图查看'
                : screenshot.status === 'loading' ? '正在识别…' : '识别失败 · 点击缩略图查看'}</span></div>
            <div className="import-actions">
              <button className="icon-control" type="button" aria-label={screenshot ? '更换截图' : '上传截图'} title={screenshot ? '更换截图' : '上传截图'} disabled={!screenshotEnabled} onClick={() => input.current?.click()}><UploadOutlined /></button>
              <button className="icon-control" type="button" aria-label="粘贴截图" title="粘贴截图" disabled={!screenshotEnabled} onClick={() => void pasteImage()}><CopyOutlined /></button>
            </div>
          </section>
        </section>

        <section className="side-section" id="side-plans" aria-label="本地方案">
          <div className="side-head">
            <button type="button" className="side-collapse" aria-expanded={plansOpen} onClick={() => setPlansOpen((value) => !value)}>
              <RightOutlined className="side-chevron" aria-hidden="true" /> 本地方案
              {plans.length > 0 && <span className="count">{plans.length}</span>}
            </button>
            <button type="button" className="text-action" disabled={!draft.members.length && !draft.covenants.length}
              onClick={() => { setPlanName(`编队 ${plans.length + 1}`); setPopup({ kind: 'save' }); }}><IconSave /> 保存当前</button>
          </div>
          <div ref={syncInert(!plansOpen)} className="accordion-wrap" data-open={plansOpen} aria-hidden={!plansOpen}>
            <div className="accordion-inner">
              <div className="plan-list">
                {!plans.length && <p className="side-empty">还没有保存的方案。</p>}
                {plans.map((plan) => <div className="plan-item" key={plan.id}>
                  <button type="button" className="plan-load" title="载入这个方案" onClick={() => {
                    replaceWorkspace(detachScreenshot(plan.draft), withBossPreference({ ...defaultScenarioSettings(), ...plan.settings }));
                    setSideDrawerOpen(false);
                    message.success('已载入方案');
                  }}>
                    <strong>{plan.name}</strong>
                  </button>
                  <button type="button" className="icon-control remove-control" aria-label={`删除方案 ${plan.name}`} onClick={() => modal.confirm({
                    title: `删除方案「${plan.name}」？`, okText: '删除', cancelText: '取消', onOk: () => deletePlan(plan.id),
                  })}><DeleteOutlined /></button>
                </div>)}
              </div>
            </div>
          </div>
        </section>

        <section className="side-section side-catalog" id="side-catalog" aria-labelledby="library-title">
          <h2 className="side-title" id="library-title">干员库</h2>
          <OperatorCatalog recent={recentOperators} select={(id, grade) => { selectOperator(id, grade); setSideDrawerOpen(false); }} />
        </section>
      </aside>

      <main className="shell-main pane" id="workspace" ref={mainPaneRef} aria-label="编队模拟">
      <div className="team-workbench">
      {multiTeams && multiTeams.length > 1 && (() => {
        const bestDps = Math.max(
          0,
          ...multiTeams.map((team) => (team.steadyDps !== null && Number.isFinite(team.steadyDps) ? team.steadyDps : 0)),
        );
        return <div className="multi-team-bar" role="region" aria-label="多人战报队伍切换">
          <div className="multi-team-tabs" role="tablist" aria-label="队伍列表">
            {multiTeams.map((team, idx) => {
              const active = idx === activeTeamIndex;
              const opCount = team.draft.members.filter((m) => m.operatorId).length;
              const isBest = bestDps > 0 && team.steadyDps !== null && Math.abs(team.steadyDps - bestDps) < 1e-6;
              return <button
                key={team.index}
                type="button"
                role="tab"
                aria-selected={active}
                className={`multi-team-btn${active ? ' is-active' : ''}${isBest ? ' is-best' : ''}`}
                onClick={() => selectMultiTeam(idx)}
              >
                <span className="multi-team-head">
                  <span className="multi-team-name">{team.label}</span>
                  <span className="multi-team-count">{opCount}人</span>
                </span>
                <strong className="multi-team-dps" aria-busy={team.pending}>
                  {team.pending && team.steadyDps === null
                    ? '计算中…'
                    : team.steadyDps !== null
                      ? summaryNumber.format(displayDps(team.steadyDps, timeDisplay))
                      : '—'}
                </strong>
                <span className="multi-team-sub">稳态 DPS</span>
              </button>;
            })}
          </div>
          <button
            type="button"
            className="icon-control multi-team-close"
            aria-label="退出多人切换"
            title="退出多人切换（保留当前队伍）"
            onClick={clearMultiTeams}
          ><CloseOutlined /></button>
        </div>;
      })()}
      {selectedCount > 0 && <div className="quick-report" aria-busy={live.pending}>
        <IconWaveform className="quick-report-icon" />
        <div>
          <span>稳态 DPS 合计</span>
          <strong><MetricNumber value={result ? displayDps(result.totals.steadyDps, timeDisplay) : null} format={(n) => summaryNumber.format(n)} /></strong>
          <DpsChange value={live.pending ? undefined : result?.totals.steadyDps} />
        </div>
        <div className="quick-report-peak">
          <span>全队峰值 DPS（{timeNumber(peakWindow, timeDisplay)}s）</span>
          <strong><MetricNumber value={peak ? displayDps(peak.dps, timeDisplay) : null} format={(n) => summaryNumber.format(n)} /></strong>
        </div>
        <div className="quick-report-boss">
          <BossAvatar bossId={bossSelection?.boss.id} name={targetName} />
          <div className="target-caption">
            <small>目标{bossSelection && (bossSelection.boss.hidden ? ' · 隐秘' : ' · 普通')}</small>
            <strong title={targetName}>{targetName}</strong>
          </div>
        </div>
        <a href="#analysis" className="action sm" aria-label="查看伤害分析">查看伤害分析</a>
      </div>}
      <section className="panel lineup-panel" aria-labelledby="lineup-title">
            <header className="panel-heading"><h2 id="lineup-title"><IconSquad /> 当前编队 <span className="count">{selectedCount}</span></h2>
              <div className="panel-controls">
                <Segmented className="card-density" role="group" aria-label="干员卡片显示">
                  <button type="button" aria-pressed={!cardsExpanded} title="简版：头像、技能和装备"
                    onClick={() => setCardsExpanded(false)}>简版</button>
                  <button type="button" aria-pressed={cardsExpanded} title="展开：完整配装"
                    onClick={() => setCardsExpanded(true)}>展开</button>
                </Segmented>
                <button type="button" className="action" disabled={!selectedCount} aria-label="加入伤害比较" title={selectedCount ? '把当前编队的主C加入伤害比较' : '先添加干员'}
                  onClick={() => setPopup({ kind: 'compare' })}><IconCompareBars /> <span>加入伤害比较</span><span className="mobile-label">比较</span></button>
                <button type="button" className="action" disabled={!draft.members.length && !draft.covenants.length} aria-label="保存方案" title="保存方案"
                  onClick={() => { setPlanName(`编队 ${plans.length + 1}`); setPopup({ kind: 'save' }); }}><IconSave /> <span>保存方案</span><span className="mobile-label">保存</span></button>
                <button type="button" className="action primary" onClick={showCatalog}><IconPlus /> 添加干员</button>
              </div>
            </header>
            <div className="lineup-body">
              <div className="lineup-main">
                {draft.members.length ? <div className={`member-grid${cardsExpanded ? ' is-expanded' : ''}`}>{draft.members.map((member) => cardsExpanded
                  ? <ExpandedMemberCard dps={memberDps.get(member.slotId)} key={member.slotId} member={member} team={draft.members}
                    duplicateIndex={memberLabelMap.get(member.slotId)?.duplicateIndex}
                    editing={editingMember?.slotId === member.slotId}
                    patch={(patch) => patchMember(member.slotId, patch)}
                    pickOperator={() => setPopup({ kind: 'operator', slotId: member.slotId })}
                    pickGear={(index) => setPopup({ kind: 'gear', slotId: member.slotId, index })}
                    setGearGrade={(index, grade) => {
                      const item = member.equipment[index];
                      if (item) changeGear(member.slotId, index, item.itemId, grade);
                    }}
                    remove={() => removeMember(member.slotId)}
                    openEditor={() => setEditingSlotId(member.slotId)}
                    onInspect={result?.members.some((r) => r.slotId === member.slotId) ? () => setInspectSlotId(member.slotId) : undefined} />
                  : <MemberCard dps={memberDps.get(member.slotId)} key={member.slotId} member={member}
                    duplicateIndex={memberLabelMap.get(member.slotId)?.duplicateIndex}
                    editing={editingMember?.slotId === member.slotId}
                    patch={(patch) => patchMember(member.slotId, patch)}
                    pickGear={(index) => setPopup({ kind: 'gear', slotId: member.slotId, index })}
                    setGearGrade={(index, grade) => {
                      const item = member.equipment[index];
                      if (item) changeGear(member.slotId, index, item.itemId, grade);
                    }}
                    removeGear={(index) => changeGear(member.slotId, index, null, 1)}
                    remove={() => removeMember(member.slotId)}
                    openEditor={() => setEditingSlotId(member.slotId)}
                    onInspect={result?.members.some((r) => r.slotId === member.slotId) ? () => setInspectSlotId(member.slotId) : undefined} />)}</div>
                  : <EmptyLineup add={showCatalog} demo={() => {
                    const demo = demoLineup();
                    replaceWorkspace(withPotentialPreference(demo.draft, loadTeamPotentialPref()), demo.settings);
                  }} />}
                {draft.unassigned.some((item) => selectableGear.has(item.itemId)) && <div className="unassigned"><span>待分配装备</span>{draft.unassigned.map((item, index) => {
                  if (!selectableGear.has(item.itemId)) return null;
                  const name = store.getEquipment(item.itemId)?.name ?? item.itemId;
                  return <label className="unassigned-item" key={index} title={name}>
                    <ItemArt kind="equipment" name={name} /><span>{name}</span>
                    <select className="ctl" aria-label={`分配${name}`} value="" disabled={!selectedCount} onChange={(event) => {
                      const id = event.currentTarget.value;
                      if (!id) return;
                      setDraft((current) => ({ ...current, unassigned: current.unassigned.filter((_, i) => i !== index),
                        members: current.members.map((m) => m.slotId === id ? { ...m, equipment: [...m.equipment, item] } : m) }));
                      rememberGear(item);
                    }}><option value="">分配给…</option>{draft.members.filter((m) => m.operatorId).map((m) =>
                      <option key={m.slotId} value={m.slotId}>{m.operatorName}</option>)}</select>
                  </label>;
                })}</div>}
                <div className="lineup-actions">
                  <button type="button" className="text-action" onClick={() => setPopup({ kind: 'potential' })}><SettingOutlined /> 潜能与养成</button>
                  <button type="button" className="text-action danger" disabled={!draft.members.length && !draft.covenants.length}
                    onClick={() => modal.confirm({
                      title: '清空当前编队？', content: '当前干员、装备和盟约配置会被清空，自定义 Buff 保留。',
                      okText: '清空编队', cancelText: '取消',
                      onOk: () => replaceWorkspace(withPotentialPreference(
                        { ...emptyDraft(), buffs: draft.buffs ?? [] }, loadTeamPotentialPref(),
                      ), settings),
                    })}>清空编队</button>
                </div>
              </div>
            </div>
            <CovenantBoard draft={draft} states={covenantStates} patchMember={patchMember} onMode={(mode) => setDraft((current) => setMode(current, mode))}
              onPick={(index) => {
                if (index === undefined) setDraft((current) => setMode(current, 'manual'));
                setPopup({ kind: 'covenant', index });
              }} onEdit={editCovenant}
              onClear={() => {
                setDraft((current) => ({ ...current, covenantMode: 'manual', covenants: [] }));
                setActiveMark(null);
              }}
              onRemove={(index) => setDraft((current) => ({ ...current, covenants: current.covenants.filter((_, i) => i !== index) }))} />
            <BuffBoard draft={draft} onAdd={() => setPopup({ kind: 'buff' })} onOpenTemplates={() => setPopup({ kind: 'templates' })}
              onEdit={editBuff} onRemove={removeBuff} onClear={clearBuffs} />
          </section>

      </div>
      <section className="panel analysis-panel" id="analysis" aria-labelledby="analysis-title" data-busy={live.pending || undefined}>
        <header className="panel-heading"><h2 id="analysis-title"><IconWaveform /> 伤害分析</h2>
          <div className="analysis-meta">
            <span>{phaseLabel(settings.phase)} · {timeNumber(settings.duration, timeDisplay)}s · 模拟 {tickOf(settings.phase)} fps</span>
            {result ? <span>{result.frameCount.toLocaleString()} 帧</span> : null}
            <Tip content="每个回合都是独立的一场战斗，本结果只算单段相位，从 t = 0 开始。">
              <span style={{ borderBottom: '1px dotted var(--c-line)', cursor: 'help' }}>单段相位口径</span>
            </Tip>
            {settings.phase === 'boss' && <span className="analysis-enemy" title={targetName}>
              <BossAvatar bossId={bossSelection?.boss.id} name={targetName} />
              <span className="analysis-enemy-name">{targetName}</span>
              {bossSelection && <span className="analysis-enemy-tag">{bossSelection.boss.hidden ? '隐秘' : '普通'}</span>}
            </span>}
            {live.pending && <span className="analysis-pending" role="status">正在更新…</span>}
          </div>
          <div className="panel-controls">
            <Segmented role="group" aria-label="时间显示"
              title={`实际时间按 ${PLAYBACK_SPEED} 倍速换算时间轴；DPS 始终按帧时间显示，不随模式变化。`}>
              <button type="button" aria-pressed={timeDisplay === 'frame'} onClick={() => setTimeDisplay('frame')}>帧时间</button>
              <button type="button" aria-pressed={timeDisplay === 'real'} onClick={() => setTimeDisplay('real')}>实际时间</button>
            </Segmented>
            <button type="button" className="action" aria-expanded={scenarioOpen} aria-pressed={scenarioOpen}
              aria-controls="scenario" onClick={() => setScenarioOpen((open) => !open)}><IconSliders /> 场景设置</button>
          </div>
        </header>
        <div ref={syncInert(!scenarioOpen)} id="scenario" className="accordion-wrap" data-open={scenarioOpen} aria-hidden={!scenarioOpen}>
          <div className="accordion-inner">
            <ScenarioControls key={scenarioVersion} settings={settings} showUrsus={showUrsus} showSteadfast={showSteadfast}
              relevance={scenarioRelevance} showAll={scenarioShowAll} onShowAll={setScenarioShowAll}
              update={(patch) => setSettings((current) => ({ ...current, ...patch }))} />
          </div>
        </div>
        {!live.pending && live.snapshot?.error && <p className="error-line" role="alert">{live.snapshot.error}</p>}
        {result && live.snapshot ? <div className="report" aria-busy={live.pending}>
          <Suspense fallback={<p className="report-loading" role="status">正在加载伤害详情…</p>}>
            <ResultView result={result} draft={live.snapshot.draft} settings={reportSettings} bands={bands} timeDisplay={timeDisplay}
              peak={peak} peakWindow={peakWindow} onPeakWindowChange={setPeakWindow}
              hiddenSlots={hidden} onToggleSlot={toggleHidden} onSetHidden={setHidden}
              inspectSlotId={inspectSlotId} onInspectSlot={setInspectSlotId} />
          </Suspense>
        </div> : <div className="analysis-empty">
          <div className="empty-metrics">{['稳态 DPS 合计', '全队峰值 DPS', '最强一击', '整场伤害'].map((label) =>
            <div key={label}><span>{label}</span><strong>—</strong></div>)}</div>
          <p>{live.pending ? '正在模拟当前编队…' : selectedCount ? '调整编队或场景后自动更新。' : '添加干员后自动生成伤害指标和时间轴。'}</p>
        </div>}
      </section>
      <footer className="workspace-foot">
        <a className="site-info-link" href="./about/" target="_blank" rel="noopener">关于本站</a>
      </footer>
      </main>
      </div>}

    </div>
    <Drawer
      open={Boolean(inspectSlotId && result && live.snapshot && result.members.some((m) => m.slotId === inspectSlotId))}
      onClose={() => setInspectSlotId(null)}
      placement="right"
      width={`min(${drawerWidth}px, 100vw)`}
      zIndex={1005}
      destroyOnHidden
      className="inspect-drawer"
      title={(() => {
        if (!inspectSlotId || !result) return '伤害明细';
        const m = result.members.find((item) => item.slotId === inspectSlotId);
        if (!m) return '伤害明细';
        const dup = memberLabelMap.get(m.slotId)?.duplicateIndex;
        return (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span>{m.name}</span>
            {dup ? <span className="member-dup">#{dup}</span> : null}
            <span style={{ fontSize: 12, fontWeight: 400, color: 'var(--c-ink-3)' }}>伤害明细</span>
          </span>
        );
      })()}
    >
      {(() => {
        if (!inspectSlotId || !result || !live.snapshot) return null;
        const m = result.members.find((item) => item.slotId === inspectSlotId);
        if (!m) return null;
        const detail = memberDetail(live.snapshot.draft, m);
        const mt = m.report.metrics;
        const sampled = m.report.sampling?.member;
        const memberSteadyDps = sampled?.steadyDps ?? mt.steadyDps;
        const memberBattleDamage = sampled?.battleDamage ?? mt.battleDamage;
        const sharePct = sampled
          ? Math.max(0, Math.min(100, sampled.share * 100))
          : result.totals.battleDamage > 0 ? Math.max(0, Math.min(100, (memberBattleDamage / result.totals.battleDamage) * 100)) : 0;
        const peakText = peak ? summaryNumber.format(displayDps((peak.damageBySlot[m.slotId] ?? 0) / peak.seconds, timeDisplay)) : '—';
        const bigText = (n: number) => (Math.abs(n) >= 1e8 ? `${(n / 1e8).toFixed(2)} 亿` : Math.abs(n) >= 1e4 ? `${(n / 1e4).toFixed(2)} 万` : n.toFixed(0));
        return (
          <div className="inspect-drawer-body">
            <div
              className="inspect-drawer-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label="拖动调整侧边栏宽度"
              title="拖动左边缘调整宽度"
              onPointerDown={startDrawerResize}
            />
            <div className="member-inspector-stats" style={{ marginBottom: 12, padding: '10px 12px', background: 'var(--surface)', border: '1px solid var(--c-line)' }}>
              <div>
                <span>稳态 DPS</span>
                <strong className="mono" style={{ color: 'var(--c-accent)' }}>{summaryNumber.format(displayDps(memberSteadyDps, timeDisplay))}</strong>
              </div>
              <div>
                <span>峰值 DPS（{timeNumber(peakWindow, timeDisplay)}s）</span>
                <strong className="mono">{peakText}</strong>
              </div>
              <div>
                <span>全队占比</span>
                <strong className="mono">{sharePct.toFixed(1)}%</strong>
              </div>
              <div>
                <span>整场伤害</span>
                <strong className="mono">{bigText(memberBattleDamage)}</strong>
              </div>
            </div>
            {detail ? (
              <Suspense fallback={<p className="report-loading" role="status">正在加载明细…</p>}>
                <MemberDetailPanel key={m.slotId} detail={detail} accent="var(--c-accent)" timeDisplay={timeDisplay} />
              </Suspense>
            ) : (
              <div style={{ padding: 12, color: 'var(--c-ink-3)', fontSize: 12 }}>无法生成明细</div>
            )}
          </div>
        );
      })()}
    </Drawer>
    <Modal open={Boolean(editingMember)} title="编辑干员" onCancel={() => setEditingSlotId(null)}
      footer={null} destroyOnHidden width={720} className="workspace-modal member-editor-modal" wrapClassName="picker-dialog" centered>
      {editingMember && <MemberEditor dps={memberDps.get(editingMember.slotId)} member={editingMember} team={draft.members}
        duplicateIndex={memberLabelMap.get(editingMember.slotId)?.duplicateIndex}
        patch={(patch) => patchMember(editingMember.slotId, patch)}
        pickOperator={() => setPopup({ kind: 'operator', slotId: editingMember.slotId })}
        pickGear={(index) => setPopup({ kind: 'gear', slotId: editingMember.slotId, index })}
        setGearGrade={(index, grade) => {
          const item = editingMember.equipment[index];
          if (item) changeGear(editingMember.slotId, index, item.itemId, grade);
        }}
        removeGear={(index) => changeGear(editingMember.slotId, index, null, 1)}
        remove={() => removeMember(editingMember.slotId)}
        onInspect={result?.members.some((r) => r.slotId === editingMember.slotId) ? () => setInspectSlotId(editingMember.slotId) : undefined} />}
    </Modal>
    <Modal open={popup !== null} title={popup ? popupTitles[popup.kind] : ''}
      onCancel={() => setPopup(null)}
      closable={popup?.kind !== 'notice' && !compareLocked} maskClosable={popup?.kind !== 'notice' && !compareLocked}
      keyboard={popup?.kind !== 'notice' && !compareLocked}
      footer={null} destroyOnHidden width={(popup && popupWidths[popup.kind]) || 700}
      className="workspace-modal" centered
      wrapClassName={popup?.kind === 'save' || popup?.kind === 'notice' ? 'compact-dialog' : 'picker-dialog'}>
      {popup?.kind === 'notice' && <div className="site-info">
        <p>{usageNotice.summary}</p>
        <p>{usageNotice.feedback}</p>
        <div className="site-info-actions">
          <div className="site-info-links">
            <a className="site-info-link" href="./about/" target="_blank" rel="noopener">关于本站</a>
            <a className="site-info-link" href={__PROJECT_REPOSITORY_URL__} target="_blank" rel="noreferrer">GitHub</a>
          </div>
          <div className="site-info-confirm">
            <label className="site-info-checkbox">
              <input type="checkbox" checked={rememberUsageNotice} onChange={(event) => setRememberUsageNotice(event.target.checked)} />
              不再弹出
            </label>
            <button className="action primary" type="button" onClick={() => {
              if (rememberUsageNotice) {
                try { localStorage.setItem(usageNoticeKey, usageNoticeRevision); } catch { /* Storage may be unavailable. */ }
              }
              setPopup(null);
            }}>我知道了</button>
          </div>
        </div>
      </div>}
      {popup?.kind === 'operator' && <OperatorCatalog recent={recentOperators} selected={modalMember?.operatorId}
        initialGrade={modalMember?.state === 'normal' ? 1 : 2}
        select={(id, grade) => selectOperator(id, grade, popup.slotId)} replacing={Boolean(popup.slotId)} />}
      {popup?.kind === 'gear' && modalMember && <EquipmentCatalog recent={recentGear}
        initialGrade={modalMember.equipment[popup.index]?.grade ?? 1} selected={modalMember.equipment[popup.index]?.itemId}
        select={(id, grade) => changeGear(popup.slotId, popup.index, id, grade)}
        remove={modalMember.equipment[popup.index] ? () => changeGear(popup.slotId, popup.index, null, 1) : undefined} />}
      {popup?.kind === 'covenant' && <CovenantCatalog configured={new Set(draft.covenants.flatMap((c, i) => i === popup.index ? [] : [c.id]))}
        select={(id) => selectCovenant(id, popup.index)} />}
      {popup?.kind === 'buff' && <BuffDialog draft={draft} onConfirm={addBuff} onCancel={() => setPopup(null)} />}
      {popup?.kind === 'templates' && <BuffTemplatesDialog draft={draft} onApply={appendBuffs} onClose={() => setPopup(null)} />}
      {popup?.kind === 'potential' && <PotentialDialog draft={draft}
        onTeamPatch={(patch) => setDraft((current) => ({ ...current, ...patch }))}
        onMemberPatch={patchMember}
        onClose={() => setPopup(null)} />}
      {popup?.kind === 'compare' && <AddToCompareDialog draft={draft} settings={settings} result={result} stale={live.pending}
        existingCount={snapshots.length} maxCount={COMPARE_MAX_SNAPSHOTS}
        onBusyChange={setCompareBusy}
        onClose={() => setPopup(null)} onAdded={() => setSnapshots(loadSnapshots())} />}
      {popup?.kind === 'save' && <form className="save-form" onSubmit={(event) => { event.preventDefault(); savePlan(planName); }}>
        <label>方案名称<input className="ctl" autoFocus value={planName} onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setPlanName(event.target.value)} maxLength={60} required /></label>
        <p>保存到此浏览器，包含干员、装备、盟约和场景设置。</p>
        <button className="action primary" type="submit" disabled={!planName.trim()}><IconSave /> 保存</button>
      </form>}
      {popup?.kind === 'screenshot' && screenshot && <div className="screenshot-preview">
        <div className="preview-label"><span>{screenshot.file.name}</span><span>{screenshot.status === 'ready' ? draft.imageSize?.join(' × ') : ''}</span></div>
        {screenshot.error && <p className="error-line" role="alert">{screenshot.error}</p>}
        {screenshot.status === 'loading' && <p role="status">正在识别…</p>}
        {screenshotUrl && <ScreenshotPreview key={screenshotUrl} url={screenshotUrl} marks={screenshot.status === 'ready' ? marks : []}
          imageSize={screenshot.status === 'ready' ? draft.imageSize : null} activeKey={activeMark} />}
        {screenshot.status === 'ready' && <div className="preview-marks">{marks.map((mark) => <button type="button" key={mark.key}
          className="action" onMouseEnter={() => setActiveMark(mark.key)} onMouseLeave={() => setActiveMark(null)}
          onFocus={() => setActiveMark(mark.key)} onBlur={() => setActiveMark(null)} onClick={() => {
            const target = document.getElementById(mark.key);
            if (!target) { setActiveMark(mark.key); return; }
            setPopup(null); requestAnimationFrame(() => target.scrollIntoView({ behavior: 'smooth', block: 'center' }));
          }}>{mark.label}</button>)}</div>}
      </div>}
    </Modal>
  </TooltipProvider>;
}
