// dsh-memory-lite — browser half.
//
// Two surfaces:
//  1. A compact session-header indicator (conversation.session.header.utilities)
//     beside the built-in "Session log" capsule: label + 3-state dot
//     (green ok / red error / gray disabled), polling /memory-status every
//     10s; a failed poll renders red (plugin unreachable).
//  2. A settings page (settings.section) editing the dsh-memory-lite
//     namespace through ctx.settingsScope: staged drafts + Save/Discard,
//     like the official plugin cards.
//
// Hand-written classic-script bundle: the module table answers require() for
// react / react/jsx-runtime only; everything else is inlined. No build step,
// no CSS files — inline styles with design-system variables.

window.__ModuleLoader__.load({
  id: '@alanzhao/dsh-memory-lite',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    const { jsx, jsxs } = require('react/jsx-runtime');
    const { useCallback, useEffect, useState } = require('react');

    let Tooltip = null;
    try {
      const primitives = require('@deepseek-ai/dsh-client-ui-primitives/client');
      if (primitives && primitives.Tooltip) Tooltip = primitives.Tooltip;
    } catch (_) {}
    if (!Tooltip) {
      try {
        const primitives = require('@deepseek-ai/dsh-client-ui-primitives');
        if (primitives && primitives.Tooltip) Tooltip = primitives.Tooltip;
      } catch (_) {}
    }

    const POLL_MS = 10000;
    const LABEL = 'memory-lite';
    const NS = 'dsh-memory-lite';

    const dotColor = {
      ok: 'var(--dsw-alias-state-success-primary)',
      error: 'var(--dsw-alias-state-error-primary)',
      disabled: 'var(--dsw-alias-label-tertiary)',
    };

    const fmtTime = (at) => {
      if (!at) return '';
      const d = new Date(at);
      const p = (n) => String(n).padStart(2, '0');
      return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    };

    const TOOLTIP = {
      zh: {
        unreachable: 'memory-lite: 插件不可达（red）',
        disabled: (mode) => 'memory-lite: 提取未启用（mode: ' + mode + '）',
        error: (detail, at) => 'memory-lite: 异常（' + detail + '）@ ' + at,
        last: (outcome, at) => 'memory-lite: 正常 · 上次 ' + outcome + ' @ ' + at,
        waiting: 'memory-lite: 正常（等待提取）',
      },
      en: {
        unreachable: 'memory-lite: plugin unreachable (red)',
        disabled: (mode) => 'memory-lite: extraction disabled (mode: ' + mode + ')',
        error: (detail, at) => 'memory-lite: error (' + detail + ') @ ' + at,
        last: (outcome, at) => 'memory-lite: ok · last ' + outcome + ' @ ' + at,
        waiting: 'memory-lite: ready to extract',
      },
    };

    const langFromLocale = (locale) => {
      let active = '';
      try {
        active = locale && typeof locale.getLocale === 'function'
          ? String((locale.getLocale() || {}).active || '')
          : '';
      } catch (_) {}
      if (!active) return 'zh';
      return active.toLowerCase().startsWith('zh') ? 'zh' : 'en';
    };

    const tooltipOf = (down, snap, lang) => {
      const copy = TOOLTIP[lang] || TOOLTIP.zh;
      if (down) return copy.unreachable;
      if (!snap) return LABEL;
      if (snap.status === 'disabled') return copy.disabled(snap.mode);
      if (snap.status === 'error') {
        const last = snap.last || {};
        return copy.error(last.note || last.outcome || (lang === 'zh' ? '未知错误' : 'unknown error'), fmtTime(last.at));
      }
      if (snap.last) return copy.last(snap.last.outcome || '', fmtTime(snap.last.at));
      return copy.waiting;
    };

    // ---- header status dot (order reads the settings namespace) ----

    function StatusDot({ connection, locale }) {
      const [snap, setSnap] = useState(null);
      const [down, setDown] = useState(false);

      const tick = useCallback(async () => {
        try {
          const result = await connection.rpc.call('/api', 'memory-status/snapshot', {});
          if (result && result.ok && result.value) {
            setSnap(result.value);
            setDown(false);
          } else {
            setDown(true);
          }
        } catch {
          setDown(true);
        }
      }, [connection]);

      useEffect(() => {
        tick();
        const timer = window.setInterval(tick, POLL_MS);
        const onVisible = () => {
          if (document.visibilityState === 'visible') tick();
        };
        document.addEventListener('visibilitychange', onVisible);
        return () => {
          window.clearInterval(timer);
          document.removeEventListener('visibilitychange', onVisible);
        };
      }, [tick]);

      const status = down ? 'error' : snap ? snap.status : 'ok';
      const color = dotColor[status] || dotColor.ok;
      const title = tooltipOf(down, snap, langFromLocale(locale));

      const dot = jsx('span', {
        style: { width: 8, height: 8, borderRadius: '50%', background: color, display: 'inline-block', flexShrink: 0 },
      });

      // The header utilities row is horizontal; match the 32px capsule chrome
      // of the built-in "Session log" button so the pair reads as one cluster.
      const capsule = jsx('div', {
        style: {
          display: 'inline-flex', alignItems: 'center', gap: 6,
          height: 32, padding: '0 12px', boxSizing: 'border-box',
          borderRadius: 18, border: '1px solid var(--dsw-alias-border-l2)',
          background: 'transparent', cursor: 'default', flexShrink: 0,
          whiteSpace: 'nowrap', WebkitAppRegion: 'no-drag',
        },
        ...(Tooltip ? {} : { title }),
        children: [
          jsx('span', {
            style: { fontSize: 12, lineHeight: '20px', color: 'var(--dsw-alias-label-tertiary)' },
            children: LABEL,
          }),
          dot,
        ],
      });

      if (Tooltip) {
        return jsx(Tooltip, {
          label: title,
          side: 'bottom',
          delayMs: 300,
          children: capsule,
        });
      }

      return capsule;
    }

    // ---- settings page (方案 A §16) ----

    // Every config field editable in the settings panel. Fields with
    // live=false are restart-applies (root/sharing): the host keeps the store
    // snapshot until the next boot, so the UI labels them and persists anyway.
    const GROUPS = [
      { id: 'extraction', label: '记忆提取' },
      { id: 'organize', label: '整理记忆' },
      { id: 'index', label: '目录注入（index）' },
      { id: 'ui', label: '界面（ui）' },
      { id: 'general', label: '存储与隐私边界' },
    ];

    // sub groups the extraction fields into related clusters so the panel
    // reads as features rather than a flat dump; undefined sub = rendered
    // directly under the group heading.
    const FIELDS = [
      { path: ['extraction', 'mode'], type: 'select', group: 'extraction', label: '提取模式', options: [['incremental', 'incremental（增量）'], ['explicit_only', 'explicit_only（仅显式）'], ['off', 'off（关闭）']], hint: 'incremental = 隐式提取开启；explicit_only/off 时指示器置灰' },
      // ---- 触发方式 ----
      { path: ['extraction', 'windowTurns'], type: 'number', group: 'extraction', sub: '触发方式', label: '窗口触发（消息数）', hint: '新增 surface 消息数 ≥ 此值触发一次提取；0 = 每条消息立即触发（非禁用）' },
      { path: ['extraction', 'idleTimeoutMin'], type: 'number', group: 'extraction', sub: '触发方式', label: '空闲兜底（分钟）', hint: '空闲 N 分钟后提取剩余窗口；0 = 空闲立即提取（非禁用）' },
      { path: ['extraction', 'turnStoppingTrigger'], type: 'toggle', group: 'extraction', sub: '触发方式', label: '回合边界触发', hint: 'agent/turn-stopping 时触发提取（成本较高）；依赖下面的最小消息数' },
      { path: ['extraction', 'flushTrigger'], type: 'toggle', group: 'extraction', sub: '触发方式', label: '会话落盘触发', hint: 'session/flush 时触发提取' },
      { path: ['extraction', 'minTurnExtract'], type: 'number', group: 'extraction', sub: '触发方式', label: '回合边界最小消息数', hint: '回合/落盘触发的未提取消息下限；0 = 无条件触发' },
      { path: ['extraction', 'turnDebounceMs'], type: 'number', group: 'extraction', sub: '触发方式', label: '回合防抖（毫秒）', hint: '回合边界提取的防抖窗口；0 = 无防抖，每次都触发' },
      // ---- 提取内容 ----
      { path: ['extraction', 'maxMessages'], type: 'number', group: 'extraction', sub: '提取内容', label: '单次消息上限', hint: '单次提取喂给 LLM 的最大消息数；0 = 窗口为空，不提取（等效禁用）' },
      { path: ['extraction', 'messageScope'], type: 'multicheck', group: 'extraction', sub: '提取内容', label: '计入窗口的消息类型', options: [['user', '用户消息'], ['assistant', '助手消息'], ['tool_result', '工具结果原文']], hint: '勾选的类型计入触发计数并进入提取窗口；工具结果默认排除（助手消息已含解读，原文只增成本与噪声）。三项全不勾 = 用默认（用户 + 助手）。保存即时生效。' },
      { path: ['extraction', 'toolResultMaxBytes'], type: 'number', group: 'extraction', sub: '提取内容', label: '工具结果截断（字节）', hint: '仅当上方勾选“工具结果原文”时生效：每条 tool_result 喂给 LLM 前的截断字节；0 = 工具内容全部丢弃' },
      { path: ['extraction', 'includeDigest'], type: 'toggle', group: 'extraction', sub: '提取内容', label: '携带会话摘要', hint: '提取时携带滚动会话 digest' },
      { path: ['extraction', 'dedup'], type: 'toggle', group: 'extraction', sub: '提取内容', label: '去重检索', hint: '提取前 grep 已有记忆做去重/矛盾判断' },
      // ---- 提取模型 ----
      { path: ['extraction', 'llm', 'route'], type: 'dynamic-select', dynamic: 'route', group: 'extraction', sub: '提取模型', label: '提取模型', hint: '提取运行的模型；跟随全局默认 = 用 agent-default-model 当前值（活）' },
      { path: ['extraction', 'llm', 'reasoningEffort'], type: 'dynamic-select', dynamic: 'effort', group: 'extraction', sub: '提取模型', label: '推理强度', hint: '跟随全局默认 = 用默认模型的推理强度；选项按所选模型的配置读取' },
      // ---- 可靠性 ----
      { path: ['extraction', 'parseRetry'], type: 'toggle', group: 'extraction', sub: '可靠性', label: '解析失败重试', hint: 'JSON 解析失败时一次廉价 repair 调用' },
      { path: ['extraction', 'auditLog'], type: 'toggle', group: 'extraction', sub: '可靠性', label: '审计日志', hint: '写 ~/.agent-memory/sessions/{session-id}.json 与 extraction.log' },
      { path: ['extraction', 'maxConcurrentRequests'], type: 'number', group: 'extraction', sub: '可靠性', label: '并发提取上限', hint: '预留字段，当前未接线（改动不生效）' },
      { path: ['organize', 'verification'], type: 'select', group: 'organize', label: '核实范围', options: [['off', '不核实（只看记忆文本）'], ['local', '只查本机'], ['remote', '本机 + 只读查看远程系统']], hint: '整理时允许模型怎样核对记忆是否与实际相符。这是给模型的指令，不是权限隔离；写入记忆始终需要你在确认卡上同意' },
      { path: ['organize', 'instructions'], type: 'textarea', group: 'organize', label: '补充说明', placeholder: '例如：可以用 ssh <主机> 只读查看服务状态；不要重启任何服务', hint: '原样交给整理会话，可写可访问的主机、禁止的操作等；只保存在本机配置里，不要填写密码或密钥' },
      { path: ['index', 'maxTokens'], type: 'number', group: 'index', label: '目录 token 上限', hint: 'L0 目录近似 token 上限（默认 3500）；低于上限全展开，超出自动切换为「偏好 + 热主题 + 折叠地图」' },
      { path: ['ui', 'headerOrder'], type: 'number', group: 'ui', label: '指示器位置', hint: '预留字段，当前未接线（指示器固定 order: -20）' },
      { path: ['root'], type: 'text', group: 'general', label: '记忆根目录', hint: '重启生效；MemoryStore 构造时固定' },
      { path: ['privacy', 'hidePrivate'], type: 'toggle', group: 'general', label: '一键隐藏隐私记忆（投屏模式）', hint: '开启后所有会话均屏蔽 private/ 命名空间，保存即生效' },
      { path: ['privacy', 'namespace'], type: 'text', group: 'general', label: '隐私命名空间', hint: '存放个人敏感记忆的顶层目录名（默认 private），保存即生效' },
    ];

    const pathKey = (path) => path.join('.');

    // Schema/resolve defaults mirrored from src/config.ts. The settings service
    // resolves the namespace with schemastery (which fills nothing for absent
    // keys), so the panel shows these when the stored document has no value —
    // the same defaults the host's resolveConfig applies.
    const DEFAULTS = {
      'root': '~/.agent-memory',
      'privacy.namespace': 'private',
      'privacy.hidePrivate': false,
      'organize.verification': 'local',
      'organize.instructions': '',
      'index.maxTokens': 3500,
      'index.hotBudgetRatio': 0.7,
      'tools.schemaMinimal': true,
      'extraction.mode': 'incremental',
      'extraction.windowTurns': 50,
      'extraction.idleTimeoutMin': 30,
      'extraction.maxMessages': 20,
      'extraction.messageScope': ['user', 'assistant'],
      'extraction.toolResultMaxBytes': 2048,
      'extraction.includeDigest': true,
      'extraction.dedup': true,
      'extraction.turnStoppingTrigger': true,
      'extraction.flushTrigger': true,
      'extraction.minTurnExtract': 5,
      'extraction.turnDebounceMs': 30000,
      'extraction.auditLog': true,
      'extraction.maxConcurrentRequests': 1,
      'extraction.parseRetry': true,
      'extraction.llm.route': '',
      'extraction.llm.reasoningEffort': '',
      'ui.headerOrder': -1,
    };

    // Read a nested value by path (undefined when absent).
    const readPath = (obj, path) => {
      let cur = obj;
      for (const part of path) {
        if (cur === null || typeof cur !== 'object') return undefined;
        cur = cur[part];
      }
      return cur;
    };

    // Keep a stored value visible when its option disappears. A provider model
    // can be renamed or deleted while the route (or a reasoning effort) stays
    // pinned in settings; without this the select silently falls back to its
    // first entry, so the page looks healthy while extraction keeps calling a
    // dead model (2026-09-16: route huoshan/deepseek-v4-flash rendered as
    // follow-global-default).
    //   list      - current options, the '' default first.
    //   current   - stored (or drafted) value.
    //   listReady - whether list is authoritative: the catalog/effort fetch
    //               already answered. While it has not, the stored value is
    //               shown as-is and never flagged.
    const withStoredValue = (list, current, listReady, label) => {
      const options = list || [];
      const value = current === undefined || current === null ? '' : String(current);
      if (value === '') return { options, stale: false };
      if (options.some((opt) => String(opt[0]) === value)) return { options, stale: false };
      const head = listReady ? [value, label(value)] : [value, value];
      return { options: [head, ...options], stale: listReady };
    };

    const rowStyle = { marginBottom: 12, maxWidth: 420 };
    const labelStyle = { display: 'block', fontSize: 13, lineHeight: '20px', color: 'var(--dsw-alias-label-primary)', marginBottom: 4 };
    const hintStyle = { fontSize: 11, lineHeight: '16px', color: 'var(--dsw-alias-label-tertiary)', marginTop: 3 };
    const warningStyle = { fontSize: 11, lineHeight: '16px', color: 'var(--dsw-alias-state-error-primary)', marginTop: 3 };
    const inputStyle = {
      width: '100%', boxSizing: 'border-box', height: 28, padding: '0 8px',
      borderRadius: 6, border: '1px solid var(--dsw-alias-border-l2)',
      background: 'transparent', color: 'var(--dsw-alias-label-primary)',
      fontSize: 13, lineHeight: '20px', outline: 'none',
    };

    // ---- 提取模型下拉数据源 (§17) ----
    // Pulls the registered provider/model catalog (api.llm.models) and the live
    // global default selection (agent-default-model settings scope) once per
    // mount. Builds the two dynamic dropdown option sets:
    //  - routeOptions: [['', '跟随全局默认（当前：<provider> / <model>）'], ...all '<provider> / <model>']
    //  - effortOptionsFor(route): efforts of the selected model, prefixed with the
    //    '跟随全局默认' empty option (the model's defaultEffort when absent).
    function useModelOptions(connection, agentDefaultScope, selectedRoute) {
      const [catalog, setCatalog] = useState(null); // { groups: [{id,name,models:[{id,name}]}] }
      const [efforts, setEfforts] = useState(null); // { efforts: [], defaultEffort } for the selected route
      const [effortRoute, setEffortRoute] = useState('');
      const [failed, setFailed] = useState(false);
      const [, force] = useState(0);

      // Model catalog now comes from our own /memory-models RPC (rc.1 removed
      // the browser connection.api.llm.models aggregate; the host rebuilds the
      // same shape from ctx.llm over the plugin channel).
      useEffect(() => {
        let alive = true;
        const load = async () => {
          try {
            const res = await connection.rpc.call('/api', 'memory-models/snapshot', {});
            if (!alive) return;
            if (res && res.ok && res.value) {
              setCatalog(res.value);
              setFailed(false);
              if (!res.value.groups || res.value.groups.length === 0) {
                console.warn('[memory-lite] /memory-models returned empty groups', res.value);
              }
            } else {
              console.warn('[memory-lite] /memory-models non-ok:', res);
              setFailed(true);
            }
          } catch (err) {
            if (alive) {
              console.error('[memory-lite] /memory-models failed:', err);
              setFailed(true);
            }
          }
        };
        void load();
        return () => { alive = false; };
      }, [connection]);

      useEffect(() => {
        if (!agentDefaultScope) return undefined;
        return agentDefaultScope.subscribe(() => { force((n) => n + 1); });
      }, [agentDefaultScope]);

      const defSnap = agentDefaultScope ? agentDefaultScope.getSnapshot() : null;
      const defValue = defSnap && defSnap.status === 'ready' ? defSnap.value : undefined;
      const defProvider = defValue ? defValue.provider : undefined;
      const defModel = defValue ? defValue.model : undefined;
      const defRoute = (defProvider && defModel) ? defProvider + '/' + defModel : '';

      // Reasoning efforts belong to one concrete model route. An empty
      // selection means 跟随全局默认: that route IS the live global default
      // model, so the dropdown must offer its efforts, not just the empty
      // option (which is what the field hint already promises).
      const selectedKey = typeof selectedRoute === 'string' ? selectedRoute : '';
      const effortRouteTarget = selectedKey === '' ? defRoute : selectedKey;

      // Resolved lazily per target route through /memory-model-efforts (host
      // resolveModelInfo), not embedded in the catalog (N host calls/mount).
      // effortRoute remembers which route the fetched `efforts` describe.
      useEffect(() => {
        if (!connection || effortRouteTarget === '') { setEfforts(null); setEffortRoute(''); return; }
        let alive = true;
        const load = async () => {
          try {
            const res = await connection.rpc.call('/api', 'memory-model-efforts/snapshot', { route: effortRouteTarget });
            if (!alive) return;
            setEffortRoute(effortRouteTarget);
            setEfforts(res && res.ok && res.value ? res.value : { efforts: [], defaultEffort: undefined });
          } catch (err) {
            if (!alive) return;
            console.error('[memory-lite] /memory-model-efforts failed:', err);
            setEffortRoute(effortRouteTarget);
            setEfforts({ efforts: [], defaultEffort: undefined });
          }
        };
        void load();
        return () => { alive = false; };
      }, [connection, effortRouteTarget]);

      const routeOptions = [];
      if (defRoute !== '') {
        routeOptions.push(['', '跟随全局默认（当前：' + defRoute + '）']);
      } else {
        routeOptions.push(['', '跟随全局默认']);
      }
      if (catalog && !failed) {
        for (const group of catalog.groups || []) {
          for (const model of group.models || []) {
            routeOptions.push([group.id + '/' + model.id, group.id + ' / ' + model.id]);
          }
        }
      }

      // Options for the effort dropdown: the efforts of the route the value
      // belongs to, where '' means the live global default model (resolved
      // above). While that route's fetch is in flight only the default shows.
      const effortOptionsFor = (route) => {
        const opts = [['', '跟随全局默认']];
        const target = route === undefined || route === null || route === '' ? defRoute : String(route);
        if (target === '' || target !== effortRoute) return opts;
        const list = (efforts && efforts.efforts) || [];
        for (const eff of list) {
          opts.push([eff.id, eff.name + (eff.description ? '（' + eff.description + '）' : '')]);
        }
        return opts;
      };

      // A list is authoritative only once its fetch answered; until then a
      // stored value missing from the options is not yet known to be stale.
      const catalogReady = catalog !== null && !failed;
      const effortsReadyFor = (route) => {
        const target = route === undefined || route === null || route === '' ? defRoute : String(route);
        return target !== '' && target === effortRoute && efforts !== null;
      };
      return { routeOptions, effortOptionsFor, failed, catalogReady, effortsReadyFor };
    }

    /* ---- 统一记忆库主题概览 (v1.0: /api/memory-vault/snapshot) ---- */
    function useVaultSummary(connection) {
      const [topics, setTopics] = useState([]);
      const [totalMemories, setTotalMemories] = useState(0);
      const [privacy, setPrivacy] = useState(null);
      const [failed, setFailed] = useState(false);
      useEffect(() => {
        let alive = true;
        const load = async () => {
          try {
            const res = await connection.rpc.call('/api', 'memory-vault/snapshot', {});
            if (!alive) return;
            if (res && res.ok && res.value) {
              setTopics(res.value.topics || []);
              setTotalMemories(res.value.totalMemories || 0);
              setPrivacy(res.value.privacy || null);
              setFailed(false);
            } else {
              setFailed(true);
            }
          } catch (_) {
            if (alive) setFailed(true);
          }
        };
        void load();
        return () => { alive = false; };
      }, [connection]);
      return { topics, totalMemories, privacy, failed };
    }

    function FieldRow({ spec, value, draft, onChange, modelOptions, selectedRoute }) {
      const key = pathKey(spec.path);
      const staged = draft[key];
      const shown = staged !== undefined ? staged : value;

      let control;
      // Set by the dynamic select below when the stored value is missing from
      // its option list (the value is then also shown, flagged, as an option).
      let staleWarning = null;
      if (spec.type === 'toggle') {
        control = jsx('input', {
          type: 'checkbox',
          checked: shown === true,
          onChange: (e) => { onChange(key, e.target.checked); },
          style: { width: 16, height: 16, accentColor: 'var(--dsw-alias-state-business-primary)' },
        });
      } else if (spec.type === 'select') {
        control = jsx('select', {
          value: String(shown ?? ''),
          onChange: (e) => { onChange(key, e.target.value); },
          style: inputStyle,
          children: (spec.options || []).map(([optValue, optLabel]) =>
            jsx('option', { value: optValue, children: optLabel, key: optValue })),
        });
      } else if (spec.type === 'dynamic-select') {
        // Route dropdown: 跟随全局默认 + all registered provider/model pairs.
        // Effort dropdown: options for the currently-selected route (draft or
        // stored), falling back to the global default's effort when route unset.
        // Either list can stop containing the stored value (a provider model is
        // renamed or deleted): withStoredValue keeps that value on screen and
        // flags it instead of letting the control fall back to its first entry.
        let options;
        let listReady;
        let staleLabel;
        let isRoute = false;
        if (spec.dynamic === 'route') {
          options = modelOptions ? modelOptions.routeOptions : [];
          listReady = modelOptions ? modelOptions.catalogReady : false;
          staleLabel = (v) => v + '（已失效：provider 中已无此模型）';
          isRoute = true;
        } else {
          const routeKey = 'extraction.llm.route';
          const routeVal = draft[routeKey] !== undefined
            ? draft[routeKey]
            : (selectedRoute !== undefined ? selectedRoute : '');
          options = modelOptions && modelOptions.effortOptionsFor ? modelOptions.effortOptionsFor(routeVal) : [];
          listReady = modelOptions && modelOptions.effortsReadyFor ? modelOptions.effortsReadyFor(routeVal) : false;
          staleLabel = (v) => v + '（已失效：所选模型未声明该推理强度）';
        }
        const resolved = withStoredValue(options, shown, listReady, staleLabel);
        staleWarning = resolved.stale
          ? (isRoute
            ? '当前保存的模型已不在 provider 的模型列表中（多半是被改名或删除了）；提取仍会用它并持续失败，请重新选择。'
            : '当前保存的推理强度不在所选模型的可用列表中；提取仍会用它。')
          : null;
        control = jsx('select', {
          value: String(shown ?? ''),
          // The lazy efforts fetch follows the selected route on its own
          // (useModelOptions takes it as an argument), so nothing to re-target.
          onChange: (e) => { onChange(key, e.target.value); },
          style: inputStyle,
          children: (resolved.options || []).map(([optValue, optLabel]) =>
            jsx('option', { value: optValue, children: optLabel, key: optValue })),
        });
      } else if (spec.type === 'multicheck') {
        // Array-of-enum picker: one checkbox per allowed option; the saved
        // value is the array of checked options in spec.options order.
        const current = Array.isArray(shown) ? shown : [];
        const order = (spec.options || []).map(o => o[0]);
        const toggleOpt = (opt, on) => {
          const next = new Set(current);
          if (on) next.add(opt); else next.delete(opt);
          onChange(key, order.filter(o => next.has(o)));
        };
        control = jsx('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 }, children:
          (spec.options || []).map(([optValue, optLabel]) =>
            jsx('label', { key: optValue, style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--dsw-alias-label-primary)', cursor: 'pointer' }, children: [
              jsx('input', {
                type: 'checkbox',
                checked: current.includes(optValue),
                onChange: (e) => { toggleOpt(optValue, e.target.checked); },
                style: { width: 14, height: 14, accentColor: 'var(--dsw-alias-state-business-primary)' },
              }),
              optLabel,
            ]})),
        });
      } else if (spec.type === 'textarea') {
        control = jsx('textarea', {
          'aria-label': spec.label,
          value: shown === undefined || shown === null ? '' : String(shown),
          rows: 5,
          placeholder: spec.placeholder || '',
          onChange: (e) => { onChange(key, e.target.value); },
          style: { ...inputStyle, height: 'auto', minHeight: 96, padding: '6px 8px', resize: 'vertical', fontFamily: 'inherit' },
        });
      } else {
        control = jsx('input', {
          type: 'text',
          value: shown === undefined || shown === null ? '' : String(shown),
          inputMode: spec.type === 'number' ? 'numeric' : undefined,
          placeholder: spec.type === 'number' ? '0' : '',
          onChange: (e) => { onChange(key, e.target.value); },
          style: inputStyle,
        });
      }

      return jsx('div', { style: rowStyle, children: [
        jsx('label', { style: labelStyle, children: spec.label }),
        control,
        staleWarning === null ? null : jsx('div', { style: warningStyle, children: staleWarning }),
        jsx('div', { style: hintStyle, children: spec.hint || '' }),
      ]});
    }

    /* ---- 记忆库浏览与编辑 (v2.3: /api/memory-files/*) ---- */

    const STALE_PATTERN = /\s*⚠stale\s*$/u;

    function stripStale(summary) {
      return typeof summary === 'string' ? summary.replace(STALE_PATTERN, '') : '';
    }

    function isStaleSummary(summary) {
      return typeof summary === 'string' && STALE_PATTERN.test(summary);
    }

    function formatBytes(bytes) {
      if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '0 B';
      if (bytes < 1024) return bytes + ' B';
      if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1).replace(/\.0$/, '') + ' KB';
      return (bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '') + ' MB';
    }

    function formatDateTime(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '';
      const d = new Date(ms);
      if (Number.isNaN(d.getTime())) return '';
      const p = (n) => String(n).padStart(2, '0');
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    }

    function basenameNoExt(filePath) {
      if (typeof filePath !== 'string') return '';
      const parts = filePath.split('/');
      const base = parts[parts.length - 1] || filePath;
      return base.endsWith('.md') ? base.slice(0, -3) : base;
    }

    function normalizeSavedContent(text) {
      const lf = String(text).replace(/\r\n?/g, '\n');
      return lf.length > 0 && !lf.endsWith('\n') ? lf + '\n' : lf;
    }

    const SAFE_URL_RE = /^https?:\/\/[^\s<>]+$/i;

    function renderInline(text, keyPrefix) {
      if (!text) return text;
      const out = [];
      let buf = '';
      let i = 0;
      let part = 0;
      const flush = () => {
        if (buf.length > 0) {
          out.push(buf);
          buf = '';
        }
      };
      while (i < text.length) {
        const ch = text[i];
        if (ch === '`') {
          const end = text.indexOf('`', i + 1);
          if (end > i + 1) {
            flush();
            out.push(jsx('code', {
              key: keyPrefix + '-c-' + (part++),
              style: {
                fontFamily: 'var(--ds-font-family-code)',
                fontSize: '0.92em',
                padding: '1px 4px',
                borderRadius: 4,
                background: 'var(--dsw-alias-bg-secondary, rgba(128,128,128,0.12))',
              },
              children: text.slice(i + 1, end),
            }));
            i = end + 1;
            continue;
          }
        }
        if (ch === '[') {
          const closeBracket = text.indexOf(']', i + 1);
          if (closeBracket > i + 1 && text[closeBracket + 1] === '(') {
            const closeParen = text.indexOf(')', closeBracket + 2);
            if (closeParen > closeBracket + 2) {
              const label = text.slice(i + 1, closeBracket);
              const rawUrl = text.slice(closeBracket + 2, closeParen).trim();
              if (!label.includes('\n') && !rawUrl.includes('\n') && SAFE_URL_RE.test(rawUrl)) {
                flush();
                out.push(jsx('a', {
                  key: keyPrefix + '-a-' + (part++),
                  href: rawUrl,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  style: {
                    color: 'var(--dsw-alias-state-business-primary)',
                    textDecoration: 'underline',
                  },
                  children: label,
                }));
                i = closeParen + 1;
                continue;
              }
            }
          }
        }
        if (ch === '*' && text[i + 1] === '*') {
          const end = text.indexOf('**', i + 2);
          if (end > i + 2) {
            flush();
            out.push(jsx('strong', {
              key: keyPrefix + '-b-' + (part++),
              children: text.slice(i + 2, end),
            }));
            i = end + 2;
            continue;
          }
        }
        if (ch === '*' && text[i + 1] !== '*' && text[i + 1] !== ' ' && text[i + 1] !== undefined) {
          const end = text.indexOf('*', i + 1);
          if (end > i + 1 && text[end - 1] !== ' ' && text[end + 1] !== '*') {
            flush();
            out.push(jsx('em', {
              key: keyPrefix + '-i-' + (part++),
              children: text.slice(i + 1, end),
            }));
            i = end + 1;
            continue;
          }
        }
        buf += ch;
        i += 1;
      }
      flush();
      return out.length === 1 && typeof out[0] === 'string' ? out[0] : out;
    }

    function renderMarkdown(content) {
      const raw = typeof content === 'string' ? content : '';
      if (raw.trim() === '') {
        return jsx('div', {
          style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary)', fontStyle: 'italic' },
          children: '（文件内容为空）',
        });
      }
      const lines = raw.replace(/\r\n?/g, '\n').split('\n');
      const blocks = [];
      let i = 0;
      let bKey = 0;

      const isBlank = (l) => /^\s*$/.test(l);
      const isFence = (l) => /^\s*```/.test(l);
      const isHr = (l) => /^\s*(?:---+|\*\*\*+|___+)\s*$/.test(l);
      const headingMatch = (l) => /^(#{1,4})\s+(.*)$/.exec(l);
      const isQuote = (l) => /^\s*>\s?/.test(l);
      const ulMatch = (l) => /^\s*[-*+]\s+(.*)$/.exec(l);
      const olMatch = (l) => /^\s*\d+\.\s+(.*)$/.exec(l);

      while (i < lines.length) {
        const line = lines[i];
        if (isBlank(line)) {
          i += 1;
          continue;
        }
        if (isFence(line)) {
          const codeLines = [];
          i += 1;
          while (i < lines.length && !isFence(lines[i])) {
            codeLines.push(lines[i]);
            i += 1;
          }
          if (i < lines.length && isFence(lines[i])) i += 1;
          blocks.push(jsx('pre', {
            key: 'b-' + (bKey++),
            style: {
              margin: '8px 0',
              padding: '8px 10px',
              borderRadius: 6,
              border: '1px solid var(--dsw-alias-border-l2)',
              background: 'var(--dsw-alias-bg-secondary, rgba(128,128,128,0.08))',
              overflowX: 'auto',
              fontFamily: 'var(--ds-font-family-code)',
              fontSize: 12,
              lineHeight: '18px',
              color: 'var(--dsw-alias-label-primary)',
            },
            children: jsx('code', { children: codeLines.join('\n') }),
          }));
          continue;
        }
        const hm = headingMatch(line);
        if (hm) {
          const level = hm[1].length;
          const tag = 'h' + level;
          const sizes = { 1: 16, 2: 14, 3: 13, 4: 12 };
          const margins = { 1: '10px 0 6px', 2: '10px 0 4px', 3: '8px 0 4px', 4: '6px 0 2px' };
          const hid = bKey++;
          blocks.push(jsx(tag, {
            key: 'b-' + hid,
            style: {
              margin: margins[level],
              fontSize: sizes[level],
              fontWeight: 600,
              lineHeight: '22px',
              color: 'var(--dsw-alias-label-primary)',
            },
            children: renderInline(hm[2], 'h-' + hid),
          }));
          i += 1;
          continue;
        }
        if (isHr(line)) {
          blocks.push(jsx('hr', {
            key: 'b-' + (bKey++),
            style: {
              border: 'none',
              borderTop: '1px solid var(--dsw-alias-border-l2)',
              margin: '10px 0',
            },
          }));
          i += 1;
          continue;
        }
        if (isQuote(line)) {
          const qLines = [];
          while (i < lines.length && isQuote(lines[i])) {
            qLines.push(lines[i].replace(/^\s*>\s?/, ''));
            i += 1;
          }
          const qId = bKey++;
          blocks.push(jsx('blockquote', {
            key: 'b-' + qId,
            style: {
              margin: '8px 0',
              padding: '4px 10px',
              borderLeft: '3px solid var(--dsw-alias-border-l2)',
              color: 'var(--dsw-alias-label-secondary)',
              fontSize: 13,
              lineHeight: '20px',
            },
            children: qLines.map((ql, idx) => jsx('div', {
              key: 'q-' + qId + '-' + idx,
              children: renderInline(ql, 'q-' + qId + '-' + idx),
            })),
          }));
          continue;
        }
        if (ulMatch(line)) {
          const items = [];
          const listId = bKey++;
          while (i < lines.length) {
            const m = ulMatch(lines[i]);
            if (!m) break;
            items.push(jsx('li', {
              key: 'ul-' + listId + '-' + items.length,
              style: { marginBottom: 3 },
              children: renderInline(m[1], 'ul-' + listId + '-' + items.length),
            }));
            i += 1;
          }
          blocks.push(jsx('ul', {
            key: 'b-' + listId,
            style: {
              margin: '6px 0',
              paddingLeft: 18,
              fontSize: 13,
              lineHeight: '20px',
              color: 'var(--dsw-alias-label-primary)',
            },
            children: items,
          }));
          continue;
        }
        if (olMatch(line)) {
          const items = [];
          const listId = bKey++;
          while (i < lines.length) {
            const m = olMatch(lines[i]);
            if (!m) break;
            items.push(jsx('li', {
              key: 'ol-' + listId + '-' + items.length,
              style: { marginBottom: 3 },
              children: renderInline(m[1], 'ol-' + listId + '-' + items.length),
            }));
            i += 1;
          }
          blocks.push(jsx('ol', {
            key: 'b-' + listId,
            style: {
              margin: '6px 0',
              paddingLeft: 20,
              fontSize: 13,
              lineHeight: '20px',
              color: 'var(--dsw-alias-label-primary)',
            },
            children: items,
          }));
          continue;
        }
        const pLines = [];
        while (
          i < lines.length &&
          !isBlank(lines[i]) &&
          !isFence(lines[i]) &&
          !isHr(lines[i]) &&
          !headingMatch(lines[i]) &&
          !isQuote(lines[i]) &&
          !ulMatch(lines[i]) &&
          !olMatch(lines[i])
        ) {
          pLines.push(lines[i]);
          i += 1;
        }
        const pId = bKey++;
        const pChildren = [];
        for (let idx = 0; idx < pLines.length; idx += 1) {
          if (idx > 0) pChildren.push(jsx('br', { key: 'br-' + pId + '-' + idx }));
          const rendered = renderInline(pLines[idx], 'p-' + pId + '-' + idx);
          if (Array.isArray(rendered)) {
            for (const r of rendered) pChildren.push(r);
          } else {
            pChildren.push(rendered);
          }
        }
        blocks.push(jsx('p', {
          key: 'b-' + pId,
          style: {
            margin: '6px 0',
            fontSize: 13,
            lineHeight: '20px',
            color: 'var(--dsw-alias-label-primary)',
            wordBreak: 'break-word',
          },
          children: pChildren,
        }));
      }

      return jsx('div', {
        style: { wordBreak: 'break-word' },
        children: blocks,
      });
    }

    function MarkdownPreview({ content }) {
      return renderMarkdown(content);
    }

    const vaultBtnBase = {
      height: 28,
      padding: '0 10px',
      borderRadius: 6,
      border: '1px solid var(--dsw-alias-border-l2)',
      background: 'transparent',
      color: 'var(--dsw-alias-label-primary)',
      fontSize: 12,
      cursor: 'pointer',
      whiteSpace: 'nowrap',
      boxSizing: 'border-box',
    };

    const vaultPrimaryBtn = {
      ...vaultBtnBase,
      border: '1px solid var(--dsw-alias-state-business-primary)',
      background: 'var(--dsw-alias-state-business-primary)',
      color: 'var(--dsw-alias-label-primary-inverted)',
      fontWeight: 500,
    };

    const vaultBadgeStyle = (tone) => {
      const palette = {
        neutral: { color: 'var(--dsw-alias-label-secondary)', border: 'var(--dsw-alias-border-l2)' },
        private: { color: 'var(--dsw-alias-state-warning-primary, var(--dsw-alias-label-secondary))', border: 'var(--dsw-alias-state-warning-primary, var(--dsw-alias-border-l2))' },
        warning: { color: 'var(--dsw-alias-state-warning-primary, #d97706)', border: 'var(--dsw-alias-state-warning-primary, #d97706)' },
        danger: { color: 'var(--dsw-alias-state-error-primary)', border: 'var(--dsw-alias-state-error-primary)' },
        accent: { color: 'var(--dsw-alias-state-business-primary)', border: 'var(--dsw-alias-state-business-primary)' },
      };
      const c = palette[tone] || palette.neutral;
      return {
        display: 'inline-block',
        fontSize: 11,
        lineHeight: '16px',
        padding: '0 5px',
        borderRadius: 4,
        border: '1px solid ' + c.border,
        color: c.color,
        flexShrink: 0,
        whiteSpace: 'nowrap',
      };
    };

    const KIND_LABELS = { memory: '记忆', charter: '宪章', index: '索引' };

    const ORGANIZE_PROMPT = '请用 organize_memory 整理我的长期记忆（范围：建议的文件）。先扫描、阅读并核实，逐项给出提案和编号清单，等我选择后再写入。';

    function MemoryVaultView({ connection, onDirtyChange, onTotalChange, onOrganize }) {
      const [ctrl] = useState({ listSeq: 0, readSeq: 0, alive: true });
      const [listState, setListState] = useState('loading');
      const [listData, setListData] = useState(null);
      const [listError, setListError] = useState('');
      const [search, setSearch] = useState('');
      const [topicFilter, setTopicFilter] = useState('');

      const [selectedPath, setSelectedPath] = useState(null);
      const [fileLoading, setFileLoading] = useState(false);
      const [fileError, setFileError] = useState('');
      const [loadedFile, setLoadedFile] = useState(null);
      const [viewMode, setViewMode] = useState('preview');

      const [editContent, setEditContent] = useState('');
      const [editSummary, setEditSummary] = useState('');
      const [initialSummary, setInitialSummary] = useState('');
      const [saving, setSaving] = useState(false);
      const [saveStatus, setSaveStatus] = useState(null);
      const [pendingAction, setPendingAction] = useState(null);

      useEffect(() => {
        ctrl.alive = true;
        return () => {
          ctrl.alive = false;
        };
      }, [ctrl]);

      const loadList = useCallback(async (silent) => {
        if (!connection || !connection.rpc || typeof connection.rpc.call !== 'function') {
          if (!silent) {
            setListState('error');
            setListError('无法连接记忆库 RPC 服务');
          }
          return;
        }
        const seq = ctrl.listSeq + 1;
        ctrl.listSeq = seq;
        if (!silent) {
          setListState('loading');
          setListError('');
        }
        try {
          const res = await connection.rpc.call('/api', 'memory-files/list', {});
          if (!ctrl.alive || ctrl.listSeq !== seq) return;
          if (res && res.ok && res.value) {
            const val = res.value;
            const files = Array.isArray(val.files) ? val.files : [];
            const normalized = {
              charter: val.charter || null,
              index: val.index || null,
              files,
              total: typeof val.total === 'number' ? val.total : files.length,
            };
            setListData(normalized);
            setListState('ready');
            setListError('');
            if (typeof onTotalChange === 'function') onTotalChange(normalized.total);
          } else if (!silent) {
            const msg = (res && res.error && res.error.message) ? res.error.message : '加载记忆库失败';
            setListError(msg);
            setListState('error');
          }
        } catch (err) {
          if (!ctrl.alive || ctrl.listSeq !== seq) return;
          if (!silent) {
            setListError(err && err.message ? err.message : String(err));
            setListState('error');
          }
        }
      }, [connection, ctrl, onTotalChange]);

      useEffect(() => {
        void loadList(false);
      }, [loadList]);

      const isEditing = selectedPath !== null && loadedFile !== null && viewMode === 'edit';
      const cleanDraftSummary = stripStale(editSummary).trim();
      const summaryChanged = Boolean(
        loadedFile &&
        loadedFile.kind === 'memory' &&
        cleanDraftSummary !== '' &&
        cleanDraftSummary !== initialSummary
      );
      const dirty = Boolean(
        isEditing &&
        loadedFile &&
        (editContent !== loadedFile.content || summaryChanged)
      );

      useEffect(() => {
        if (typeof onDirtyChange === 'function') onDirtyChange(dirty);
      }, [dirty, onDirtyChange]);

      useEffect(() => {
        return () => {
          if (typeof onDirtyChange === 'function') onDirtyChange(false);
        };
      }, [onDirtyChange]);

      const openFileImmediate = useCallback(async (filePath, nextMode) => {
        if (!connection || !connection.rpc || typeof connection.rpc.call !== 'function') {
          setSelectedPath(filePath);
          setLoadedFile(null);
          setFileLoading(false);
          setFileError('无法连接记忆库 RPC 服务');
          return;
        }
        const seq = ctrl.readSeq + 1;
        ctrl.readSeq = seq;
        setSelectedPath(filePath);
        setFileLoading(true);
        setFileError('');
        setSaveStatus(null);
        setPendingAction(null);
        if (nextMode !== 'keep') {
          setLoadedFile(null);
          setViewMode(nextMode || 'preview');
        }
        try {
          const res = await connection.rpc.call('/api', 'memory-files/read', { path: filePath });
          if (!ctrl.alive || ctrl.readSeq !== seq) return;
          if (res && res.ok && res.value) {
            const file = res.value;
            const text = typeof file.content === 'string' ? file.content : '';
            const baseSum = file.kind === 'memory' ? stripStale(file.summary || '').trim() : '';
            setLoadedFile(file);
            setEditContent(text);
            setInitialSummary(baseSum);
            setEditSummary(baseSum);
            setFileLoading(false);
            setFileError('');
            if (nextMode === 'edit' && file.editable) {
              setViewMode('edit');
            } else if (nextMode !== 'keep' || !file.editable) {
              setViewMode('preview');
            }
          } else {
            const msg = (res && res.error && res.error.message) ? res.error.message : '读取文件失败';
            setFileError(msg);
            setFileLoading(false);
          }
        } catch (err) {
          if (!ctrl.alive || ctrl.readSeq !== seq) return;
          setFileError(err && err.message ? err.message : String(err));
          setFileLoading(false);
        }
      }, [connection, ctrl]);

      const backToListImmediate = useCallback(() => {
        ctrl.readSeq += 1;
        setSelectedPath(null);
        setLoadedFile(null);
        setFileLoading(false);
        setFileError('');
        setViewMode('preview');
        setSaveStatus(null);
        setPendingAction(null);
      }, [ctrl]);

      const requestBackToList = () => {
        if (dirty) {
          setPendingAction({ type: 'back' });
          return;
        }
        backToListImmediate();
      };

      const requestOpenFile = (filePath) => {
        if (dirty) {
          setPendingAction({ type: 'open', path: filePath });
          return;
        }
        void openFileImmediate(filePath, 'preview');
      };

      const requestSwitchMode = (mode) => {
        if (mode === viewMode) return;
        if (mode === 'edit') {
          if (!loadedFile || !loadedFile.editable) return;
          setEditContent(typeof loadedFile.content === 'string' ? loadedFile.content : '');
          const baseSum = loadedFile.kind === 'memory' ? stripStale(loadedFile.summary || '').trim() : '';
          setInitialSummary(baseSum);
          setEditSummary(baseSum);
          setSaveStatus(null);
          setPendingAction(null);
          setViewMode('edit');
          return;
        }
        if (viewMode === 'edit' && dirty) {
          setPendingAction({ type: 'mode', mode });
          return;
        }
        setPendingAction(null);
        setViewMode(mode);
      };

      const handleDiscardEdit = () => {
        if (!loadedFile) return;
        setEditContent(typeof loadedFile.content === 'string' ? loadedFile.content : '');
        setEditSummary(initialSummary);
        setSaveStatus(null);
        setPendingAction(null);
        setViewMode('preview');
      };

      const handleCancelEdit = () => {
        if (dirty) {
          setPendingAction({ type: 'exit-edit' });
          return;
        }
        setPendingAction(null);
        setViewMode('preview');
      };

      const confirmPendingAction = () => {
        const act = pendingAction;
        if (!act) return;
        setPendingAction(null);
        if (act.type === 'back') {
          backToListImmediate();
        } else if (act.type === 'open') {
          void openFileImmediate(act.path, 'preview');
        } else if (act.type === 'exit-edit') {
          handleDiscardEdit();
        } else if (act.type === 'mode') {
          if (loadedFile) {
            setEditContent(typeof loadedFile.content === 'string' ? loadedFile.content : '');
            setEditSummary(initialSummary);
          }
          setSaveStatus(null);
          setViewMode(act.mode);
        } else if (act.type === 'refresh') {
          backToListImmediate();
          void loadList(false);
        }
      };

      const performSave = async (force) => {
        if (!loadedFile || !loadedFile.editable || saving) return;
        if (!connection || !connection.rpc || typeof connection.rpc.call !== 'function') {
          setSaveStatus({ kind: 'error', message: '无法连接记忆库 RPC 服务' });
          return;
        }
        setSaving(true);
        setSaveStatus(null);
        setPendingAction(null);
        try {
          const payload = {
            path: loadedFile.path,
            content: editContent,
            expectedRevision: loadedFile.revision,
          };
          if (force) {
            payload.force = true;
          }
          if (loadedFile.kind === 'memory') {
            const trimmed = stripStale(editSummary).trim();
            if (trimmed === '' || trimmed === initialSummary) {
              payload.summary = { kind: 'keep' };
            } else {
              payload.summary = { kind: 'set', text: trimmed };
            }
          }
          const res = await connection.rpc.call('/api', 'memory-files/save', payload);
          if (!ctrl.alive) return;
          if (res && res.ok && res.value) {
            const saved = res.value;
            const nextContent = normalizeSavedContent(editContent);
            const nextSummary = loadedFile.kind === 'memory'
              ? (saved.summary && typeof saved.summary.after === 'string' ? saved.summary.after : loadedFile.summary)
              : undefined;
            const nextStale = loadedFile.kind === 'memory'
              ? isStaleSummary(nextSummary || '')
              : undefined;
            const nextWarnings = Array.isArray(saved.warnings) ? saved.warnings : [];
            const nextBaseSum = loadedFile.kind === 'memory' ? stripStale(nextSummary || '').trim() : '';
            const updatedFile = {
              ...loadedFile,
              content: nextContent,
              revision: saved.revision,
              mtimeMs: saved.mtimeMs,
              sizeBytes: saved.sizeBytes,
              ...(loadedFile.kind === 'memory' ? {
                indexed: true,
                summary: nextSummary,
                stale: nextStale,
                warnings: nextWarnings,
              } : {}),
            };
            setLoadedFile(updatedFile);
            setEditContent(nextContent);
            setInitialSummary(nextBaseSum);
            setEditSummary(nextBaseSum);
            setViewMode('preview');
            setSaveStatus({
              kind: 'saved',
              message: saved.archived ? '已保存（旧版本已归档）' : '已保存',
              warnings: nextWarnings,
            });
            void loadList(true);
          } else {
            const err = (res && res.error) || { code: 'unknown', message: '保存失败', details: {} };
            if (err.code === 'memory/conflict') {
              setSaveStatus({
                kind: 'conflict',
                message: '文件已被其他操作（模型/后台提取）修改，保存未覆盖。',
                details: err.details || {},
              });
            } else {
              setSaveStatus({
                kind: 'error',
                message: err.message || '保存失败',
              });
            }
          }
        } catch (err) {
          if (!ctrl.alive) return;
          setSaveStatus({
            kind: 'error',
            message: err && err.message ? err.message : String(err),
          });
        } finally {
          if (ctrl.alive) setSaving(false);
        }
      };

      const handleEditorKeyDown = (e) => {
        if (!e) return;
        const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';
        if ((e.metaKey || e.ctrlKey) && key === 's') {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          if (!saving && dirty) {
            void performSave(false);
          }
          return;
        }
        if (e.key === 'Escape') {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          if (saving) return;
          if (dirty) {
            setPendingAction({ type: 'exit-edit' });
          } else {
            setPendingAction(null);
            setViewMode('preview');
          }
        }
      };

      const dirtyConfirmBanner = pendingAction ? jsx('div', {
        role: 'alert',
        style: {
          margin: '8px 0 10px',
          padding: '8px 10px',
          borderRadius: 6,
          border: '1px solid var(--dsw-alias-state-warning-primary, #d97706)',
          background: 'var(--dsw-alias-bg-secondary, rgba(217,119,6,0.08))',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 8,
        },
        children: [
          jsx('span', {
            style: { fontSize: 12, color: 'var(--dsw-alias-label-primary)' },
            children: '有未保存的修改，确定放弃并离开？',
          }),
          jsx('div', {
            style: { display: 'flex', gap: 6 },
            children: [
              jsx('button', {
                type: 'button',
                onClick: confirmPendingAction,
                style: {
                  ...vaultBtnBase,
                  height: 24,
                  border: '1px solid var(--dsw-alias-state-error-primary)',
                  color: 'var(--dsw-alias-state-error-primary)',
                },
                children: '放弃并离开',
              }),
              jsx('button', {
                type: 'button',
                onClick: () => { setPendingAction(null); },
                style: { ...vaultBtnBase, height: 24 },
                children: '取消',
              }),
            ],
          }),
        ],
      }) : null;

      // ---- Detail view ----
      if (selectedPath !== null) {
        const detailHeader = jsx('div', {
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            paddingBottom: 10,
            marginBottom: 10,
            borderBottom: '1px solid var(--dsw-alias-border-l2)',
          },
          children: [
            jsx('div', {
              style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
              children: [
                jsx('button', {
                  type: 'button',
                  onClick: requestBackToList,
                  style: vaultBtnBase,
                  children: '← 返回列表',
                }),
                loadedFile ? jsx('div', {
                  style: { display: 'flex', alignItems: 'center', gap: 4 },
                  children: [
                    jsx('button', {
                      type: 'button',
                      onClick: () => { requestSwitchMode('preview'); },
                      style: viewMode === 'preview' ? vaultPrimaryBtn : vaultBtnBase,
                      children: '预览',
                    }),
                    jsx('button', {
                      type: 'button',
                      onClick: () => { requestSwitchMode('raw'); },
                      style: viewMode === 'raw' ? vaultPrimaryBtn : vaultBtnBase,
                      children: '原文',
                    }),
                    loadedFile.editable ? jsx('button', {
                      type: 'button',
                      onClick: () => { requestSwitchMode('edit'); },
                      style: viewMode === 'edit' ? vaultPrimaryBtn : vaultBtnBase,
                      children: '编辑',
                    }) : null,
                  ],
                }) : null,
              ],
            }),
            jsx('div', {
              style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
              children: [
                jsx('span', {
                  style: {
                    fontFamily: 'var(--ds-font-family-code)',
                    fontSize: 13,
                    fontWeight: 600,
                    color: 'var(--dsw-alias-label-primary)',
                    wordBreak: 'break-all',
                  },
                  children: selectedPath,
                }),
                loadedFile ? jsx('span', {
                  style: vaultBadgeStyle('neutral'),
                  children: KIND_LABELS[loadedFile.kind] || loadedFile.kind,
                }) : null,
                loadedFile && loadedFile.isPrivate ? jsx('span', { style: vaultBadgeStyle('private'), children: 'private' }) : null,
                loadedFile && loadedFile.stale ? jsx('span', { style: vaultBadgeStyle('warning'), children: '⚠stale' }) : null,
                loadedFile && loadedFile.kind === 'memory' && loadedFile.indexed === false
                  ? jsx('span', { style: vaultBadgeStyle('neutral'), children: '未索引' })
                  : null,
                dirty ? jsx('span', { style: vaultBadgeStyle('warning'), children: '未保存' }) : null,
              ],
            }),
            loadedFile ? jsx('div', {
              style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 10 },
              children: [
                jsx('span', { children: formatBytes(loadedFile.sizeBytes) }),
                loadedFile.mtimeMs ? jsx('span', { children: formatDateTime(loadedFile.mtimeMs) }) : null,
                loadedFile.kind === 'memory' && loadedFile.summary
                  ? jsx('span', { style: { color: 'var(--dsw-alias-label-secondary)' }, children: '摘要：' + stripStale(loadedFile.summary) })
                  : null,
              ],
            }) : null,
          ],
        });

        const readOnlyNotice = loadedFile && !loadedFile.editable ? jsx('div', {
          style: {
            marginBottom: 10,
            padding: '6px 10px',
            borderRadius: 6,
            border: '1px solid var(--dsw-alias-border-l2)',
            fontSize: 12,
            color: 'var(--dsw-alias-label-secondary)',
          },
          children: loadedFile.truncated
            ? '只读：文件超过 256 KiB，仅展示截断内容，不支持在线编辑。'
            : loadedFile.kind === 'index'
              ? '只读：记忆目录 _index.md 由系统自动维护，不可手动编辑。'
              : '只读：当前文件不可编辑。',
        }) : null;

        const saveFeedback = saveStatus ? (
          saveStatus.kind === 'saved'
            ? jsx('div', {
                style: {
                  marginBottom: 10,
                  padding: '6px 10px',
                  borderRadius: 6,
                  border: '1px solid var(--dsw-alias-state-success-primary)',
                  fontSize: 12,
                  color: 'var(--dsw-alias-state-success-primary)',
                },
                children: saveStatus.message,
              })
            : saveStatus.kind === 'conflict'
              ? jsx('div', {
                  role: 'alert',
                  style: {
                    marginBottom: 10,
                    padding: '8px 10px',
                    borderRadius: 6,
                    border: '1px solid var(--dsw-alias-state-error-primary)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  },
                  children: [
                    jsx('div', {
                      style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' },
                      children: saveStatus.message + (saveStatus.details && saveStatus.details.mtimeMs ? '（最新修改时间：' + formatDateTime(saveStatus.details.mtimeMs) + '）' : ''),
                    }),
                    jsx('div', {
                      style: { display: 'flex', gap: 8, flexWrap: 'wrap' },
                      children: [
                        jsx('button', {
                          type: 'button',
                          disabled: saving,
                          onClick: () => { void openFileImmediate(loadedFile.path, 'edit'); },
                          style: vaultBtnBase,
                          children: '重新加载最新',
                        }),
                        jsx('button', {
                          type: 'button',
                          disabled: saving,
                          onClick: () => { void performSave(true); },
                          style: {
                            ...vaultBtnBase,
                            border: '1px solid var(--dsw-alias-state-error-primary)',
                            color: 'var(--dsw-alias-state-error-primary)',
                          },
                          children: '强制覆盖',
                        }),
                      ],
                    }),
                  ],
                })
              : jsx('div', {
                  role: 'alert',
                  style: {
                    marginBottom: 10,
                    padding: '6px 10px',
                    borderRadius: 6,
                    border: '1px solid var(--dsw-alias-state-error-primary)',
                    fontSize: 12,
                    color: 'var(--dsw-alias-state-error-primary)',
                  },
                  children: saveStatus.message,
                })
        ) : null;

        const fileWarnings = (loadedFile && Array.isArray(loadedFile.warnings) && loadedFile.warnings.length > 0)
          ? jsx('div', {
              style: {
                marginBottom: 10,
                padding: '6px 10px',
                borderRadius: 6,
                border: '1px solid var(--dsw-alias-state-warning-primary, #d97706)',
                fontSize: 12,
                color: 'var(--dsw-alias-state-warning-primary, #d97706)',
              },
              children: [
                jsx('div', { style: { fontWeight: 600, marginBottom: 2 }, children: '结构提示' }),
                ...loadedFile.warnings.map((w, idx) => jsx('div', { key: 'w-' + idx, children: '· ' + w })),
              ],
            })
          : null;

        let body;
        if (fileLoading) {
          body = jsx('div', { style: { fontSize: 13, color: 'var(--dsw-alias-label-tertiary)', padding: '12px 0' }, children: '正在读取文件…' });
        } else if (fileError) {
          body = jsx('div', {
            style: { display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 0' },
            children: [
              jsx('div', { style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' }, children: fileError }),
              jsx('div', {
                children: jsx('button', {
                  type: 'button',
                  onClick: () => { void openFileImmediate(selectedPath, 'preview'); },
                  style: vaultBtnBase,
                  children: '重试',
                }),
              }),
            ],
          });
        } else if (loadedFile) {
          if (viewMode === 'edit' && loadedFile.editable) {
            body = jsx('div', {
              style: { display: 'flex', flexDirection: 'column', gap: 10 },
              children: [
                loadedFile.kind === 'memory' ? jsx('div', {
                  children: [
                    jsx('label', { style: labelStyle, children: '目录摘要' }),
                    jsx('input', {
                      type: 'text',
                      'aria-label': '目录摘要',
                      value: editSummary,
                      disabled: saving,
                      placeholder: '留空或不改则保留现有摘要（未索引文件自动生成）',
                      onChange: (e) => { setEditSummary(e.target.value); },
                      onKeyDown: handleEditorKeyDown,
                      style: inputStyle,
                    }),
                    jsx('div', { style: hintStyle, children: '留空或不改 = keep（保留现有摘要 / 未索引文件自动生成）；修改则替换目录摘要。' }),
                  ],
                }) : null,
                jsx('textarea', {
                  'aria-label': '记忆内容编辑器',
                  spellCheck: false,
                  value: editContent,
                  disabled: saving,
                  onChange: (e) => { setEditContent(e.target.value); },
                  onKeyDown: handleEditorKeyDown,
                  style: {
                    width: '100%',
                    minHeight: 320,
                    padding: '8px 10px',
                    boxSizing: 'border-box',
                    borderRadius: 6,
                    border: '1px solid var(--dsw-alias-border-l2)',
                    background: 'transparent',
                    color: 'var(--dsw-alias-label-primary)',
                    fontFamily: 'var(--ds-font-family-code)',
                    fontSize: 12,
                    lineHeight: '18px',
                    outline: 'none',
                    resize: 'vertical',
                  },
                }),
                jsx('div', {
                  style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
                  children: [
                    jsx('button', {
                      type: 'button',
                      disabled: saving,
                      onClick: () => { void performSave(false); },
                      style: { ...vaultPrimaryBtn, cursor: saving ? 'default' : 'pointer', opacity: saving ? 0.65 : 1 },
                      children: saving ? '保存中…' : '保存',
                    }),
                    jsx('button', {
                      type: 'button',
                      disabled: !dirty || saving,
                      onClick: handleDiscardEdit,
                      style: { ...vaultBtnBase, cursor: (!dirty || saving) ? 'default' : 'pointer', opacity: (!dirty || saving) ? 0.5 : 1 },
                      children: '放弃修改',
                    }),
                    jsx('button', {
                      type: 'button',
                      disabled: saving,
                      onClick: handleCancelEdit,
                      style: { ...vaultBtnBase, cursor: saving ? 'default' : 'pointer' },
                      children: '取消编辑',
                    }),
                    jsx('span', {
                      style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' },
                      children: 'Cmd/Ctrl+S 保存 · Esc 退出编辑',
                    }),
                  ],
                }),
              ],
            });
          } else if (viewMode === 'raw') {
            body = jsx('pre', {
              style: {
                margin: 0,
                padding: '10px 12px',
                borderRadius: 6,
                border: '1px solid var(--dsw-alias-border-l2)',
                fontFamily: 'var(--ds-font-family-code)',
                fontSize: 12,
                lineHeight: '18px',
                color: 'var(--dsw-alias-label-primary)',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                overflowX: 'auto',
                maxHeight: 520,
                overflowY: 'auto',
              },
              children: loadedFile.content === '' ? '（文件内容为空）' : loadedFile.content,
            });
          } else {
            body = jsx('div', {
              style: {
                padding: '8px 12px',
                borderRadius: 6,
                border: '1px solid var(--dsw-alias-border-l2)',
              },
              children: jsx(MarkdownPreview, { content: loadedFile.content }),
            });
          }
        }

        return jsx('div', {
          style: { minWidth: 0 },
          children: [
            detailHeader,
            dirtyConfirmBanner,
            readOnlyNotice,
            saveFeedback,
            fileWarnings,
            body,
          ],
        });
      }

      // ---- List view ----
      if (listState === 'loading' && !listData) {
        return jsx('div', { style: { fontSize: 13, color: 'var(--dsw-alias-label-tertiary)', padding: '12px 0' }, children: '正在加载记忆库…' });
      }

      if (listState === 'error' && !listData) {
        return jsx('div', {
          style: { display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 0' },
          children: [
            jsx('div', { style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' }, children: listError || '加载记忆库失败' }),
            jsx('div', {
              children: jsx('button', {
                type: 'button',
                onClick: () => { void loadList(false); },
                style: vaultBtnBase,
                children: '重试',
              }),
            }),
          ],
        });
      }

      const files = (listData && Array.isArray(listData.files)) ? listData.files : [];
      const charter = listData ? listData.charter : null;
      const indexFile = listData ? listData.index : null;
      const total = listData ? listData.total : 0;

      if (!charter && !indexFile && files.length === 0) {
        return jsx('div', {
          style: { display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 0' },
          children: [
            jsx('div', { style: { fontSize: 13, color: 'var(--dsw-alias-label-tertiary)' }, children: '记忆库为空' }),
            jsx('div', {
              children: jsx('button', {
                type: 'button',
                onClick: () => { void loadList(false); },
                style: vaultBtnBase,
                children: '刷新',
              }),
            }),
          ],
        });
      }

      const allTopics = [];
      const seenTopics = new Set();
      for (const f of files) {
        const t = f.topic || 'other';
        if (!seenTopics.has(t)) {
          seenTopics.add(t);
          allTopics.push(t);
        }
      }

      const q = search.trim().toLowerCase();
      const filteredFiles = files.filter((f) => {
        if (topicFilter && (f.topic || 'other') !== topicFilter) return false;
        if (!q) return true;
        const pathMatch = typeof f.path === 'string' && f.path.toLowerCase().includes(q);
        const sumMatch = typeof f.summary === 'string' && f.summary.toLowerCase().includes(q);
        return pathMatch || sumMatch;
      });

      const groupMap = new Map();
      for (const f of filteredFiles) {
        const t = f.topic || 'other';
        if (!groupMap.has(t)) groupMap.set(t, []);
        groupMap.get(t).push(f);
      }
      const topicGroups = Array.from(groupMap.entries());

      const metaMatchesQuery = (meta, label) => {
        if (topicFilter) return false;
        if (!q) return true;
        return meta.path.toLowerCase().includes(q) || label.toLowerCase().includes(q);
      };

      const metaRowStyle = {
        width: '100%',
        textAlign: 'left',
        display: 'flex',
        flexDirection: 'column',
        gap: 3,
        padding: '8px 10px',
        marginBottom: 6,
        borderRadius: 6,
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'transparent',
        cursor: 'pointer',
        boxSizing: 'border-box',
      };

      const renderMetaRow = (meta, title, badgeText) => jsx('button', {
        key: meta.path,
        type: 'button',
        'aria-current': selectedPath === meta.path ? 'true' : undefined,
        onClick: () => { requestOpenFile(meta.path); },
        style: metaRowStyle,
        children: [
          jsx('div', {
            style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, width: '100%' },
            children: [
              jsx('span', {
                style: { fontSize: 13, fontWeight: 500, color: 'var(--dsw-alias-label-primary)', wordBreak: 'break-all' },
                children: title,
              }),
              jsx('span', { style: vaultBadgeStyle('neutral'), children: badgeText }),
            ],
          }),
          jsx('div', {
            style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)', display: 'flex', gap: 10 },
            children: [
              jsx('span', { children: formatBytes(meta.sizeBytes) }),
              meta.mtimeMs ? jsx('span', { children: formatDateTime(meta.mtimeMs) }) : null,
            ],
          }),
        ],
      });

      const toolbar = jsx('div', {
        style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 12 },
        children: [
          jsx('input', {
            type: 'text',
            'aria-label': '搜索记忆文件',
            placeholder: '搜索路径或摘要…',
            value: search,
            onChange: (e) => { setSearch(e.target.value); },
            style: { ...inputStyle, flex: '1 1 180px', width: 'auto', minWidth: 140 },
          }),
          jsx('select', {
            'aria-label': '按主题筛选',
            value: topicFilter,
            onChange: (e) => { setTopicFilter(e.target.value); },
            style: { ...inputStyle, flex: '0 1 150px', width: 'auto', minWidth: 110 },
            children: [
              jsx('option', { key: '__all__', value: '', children: '全部主题' }),
              ...allTopics.map((t) => jsx('option', { key: t, value: t, children: t })),
            ],
          }),
          jsx('button', {
            type: 'button',
            onClick: () => { void loadList(false); },
            disabled: listState === 'loading',
            style: vaultBtnBase,
            children: listState === 'loading' ? '刷新中…' : '刷新',
          }),
          typeof onOrganize === 'function' ? jsx('button', {
            type: 'button',
            title: '打开一个新会话来整理记忆：精简、合并、解决冲突和过时内容。写入前会让你确认',
            onClick: () => { onOrganize(); },
            disabled: total === 0,
            style: vaultBtnBase,
            children: '整理记忆',
          }) : null,
          jsx('span', {
            style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' },
            children: (q || topicFilter) ? ('匹配 ' + filteredFiles.length + ' / 共 ' + total + ' 篇') : ('共 ' + total + ' 篇'),
          }),
        ],
      });

      const metaRows = [];
      if (charter && metaMatchesQuery(charter, '全局行动宪章 AGENTS.md')) {
        metaRows.push(renderMetaRow(charter, '全局行动宪章 AGENTS.md', '宪章'));
      }
      if (indexFile && metaMatchesQuery(indexFile, '记忆目录 _index.md（只读）')) {
        metaRows.push(renderMetaRow(indexFile, '记忆目录 _index.md（只读）', '只读'));
      }

      const fileListSection = files.length === 0
        ? jsx('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary)', padding: '6px 0' }, children: '记忆库为空' })
        : filteredFiles.length === 0
          ? jsx('div', {
              style: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0', fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' },
              children: [
                jsx('span', { children: '没有匹配的记忆文件' }),
                jsx('button', {
                  type: 'button',
                  onClick: () => { setSearch(''); setTopicFilter(''); },
                  style: { ...vaultBtnBase, height: 24 },
                  children: '清除筛选',
                }),
              ],
            })
          : topicGroups.map(([topic, items]) => jsx('div', {
              key: topic,
              style: { marginBottom: 14 },
              children: [
                jsx('div', {
                  style: {
                    fontFamily: 'var(--ds-font-family-code)',
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'var(--dsw-alias-label-secondary)',
                    margin: '6px 0',
                  },
                  children: '## ' + topic + ' (' + items.length + ')',
                }),
                ...items.map((item) => jsx('button', {
                  key: item.path,
                  type: 'button',
                  'aria-current': selectedPath === item.path ? 'true' : undefined,
                  onClick: () => { requestOpenFile(item.path); },
                  style: metaRowStyle,
                  children: [
                    jsx('div', {
                      style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, width: '100%' },
                      children: [
                        jsx('span', {
                          style: { fontSize: 13, fontWeight: 500, color: 'var(--dsw-alias-label-primary)' },
                          children: basenameNoExt(item.path),
                        }),
                        jsx('span', {
                          style: { fontFamily: 'var(--ds-font-family-code)', fontSize: 11, color: 'var(--dsw-alias-label-tertiary)', wordBreak: 'break-all' },
                          children: item.path,
                        }),
                        item.isPrivate ? jsx('span', { style: vaultBadgeStyle('private'), children: 'private' }) : null,
                        item.stale ? jsx('span', { style: vaultBadgeStyle('warning'), children: '⚠stale' }) : null,
                        !item.indexed ? jsx('span', { style: vaultBadgeStyle('neutral'), children: '未索引' }) : null,
                      ],
                    }),
                    jsx('div', {
                      style: {
                        fontSize: 12,
                        lineHeight: '17px',
                        color: item.summary ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-label-tertiary)',
                        wordBreak: 'break-word',
                      },
                      children: item.summary ? stripStale(item.summary) : '未索引',
                    }),
                    jsx('div', {
                      style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)', display: 'flex', gap: 10 },
                      children: [
                        jsx('span', { children: formatBytes(item.sizeBytes) }),
                        item.mtimeMs ? jsx('span', { children: formatDateTime(item.mtimeMs) }) : null,
                      ],
                    }),
                  ],
                })),
              ],
            }));

      return jsx('div', {
        style: { minWidth: 0 },
        children: [
          toolbar,
          listError ? jsx('div', { style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)', marginBottom: 8 }, children: listError }) : null,
          metaRows.length > 0 ? jsx('div', { style: { marginBottom: 12 }, children: metaRows }) : null,
          fileListSection,
        ],
      });
    }

    function SettingsPage({ scope, connection, agentDefaultScope, workspaceUi, close }) {
      const [draft, setDraft] = useState({});
      const [saving, setSaving] = useState(false);
      const [saved, setSaved] = useState(false);
      const [failed, setFailed] = useState(false);
      const [, force] = useState(0);
      const [activeTab, setActiveTab] = useState('settings');
      const [vaultDirty, setVaultDirty] = useState(false);
      const [pendingTab, setPendingTab] = useState(null);
      const [vaultCount, setVaultCount] = useState(null);
      const [organizeBlocked, setOrganizeBlocked] = useState(false);

      const snapshot = scope ? scope.getSnapshot() : null;
      const value = snapshot && snapshot.status === 'ready' ? snapshot.value : undefined;
      const writable = snapshot ? snapshot.writable : false;
      const loading = !snapshot || snapshot.status === 'loading';

      const draftRoute = draft['extraction.llm.route'];
      const storedRoute = readPath(value, ['extraction', 'llm', 'route']);
      const selectedRoute = draftRoute !== undefined
        ? (typeof draftRoute === 'string' ? draftRoute : '')
        : (typeof storedRoute === 'string' ? storedRoute : '');

      const modelOptions = useModelOptions(connection, agentDefaultScope, selectedRoute);
      const vault = useVaultSummary(connection);

      const handleVaultDirtyChange = useCallback((isDirty) => {
        setVaultDirty(Boolean(isDirty));
        if (!isDirty) setPendingTab(null);
      }, []);

      const handleVaultTotalChange = useCallback((total) => {
        if (typeof total === 'number' && Number.isFinite(total)) {
          setVaultCount(total);
        }
      }, []);

      useEffect(() => {
        if (!scope) return undefined;
        const unsub = scope.subscribe(() => { force((n) => n + 1); });
        let timer = null;
        const cur = scope.getSnapshot ? scope.getSnapshot() : null;
        if (!cur || cur.status === 'loading' || cur.status === 'unavailable') {
          timer = setInterval(() => {
            const next = scope.getSnapshot ? scope.getSnapshot() : null;
            if (next && (next.status === 'ready' || next.writable)) {
              force((n) => n + 1);
              if (timer) { clearInterval(timer); timer = null; }
            }
          }, 200);
        }
        return () => {
          unsub();
          if (timer) clearInterval(timer);
        };
      }, [scope]);

      const setField = (key, val) => {
        setDraft((d) => ({ ...d, [key]: val }));
        setSaved(false);
        setFailed(false);
      };

      const fieldValue = (spec) => {
        const key = pathKey(spec.path);
        const fallback = DEFAULTS[key];
        const chosen = draft[key] !== undefined ? draft[key] : readPath(value, spec.path);
        if (chosen === undefined) return fallback;
        // The host resolves an empty multicheck to its default
        // (normalizeMessageScope: [] -> user+assistant), so the panel has to
        // show that same selection — otherwise it renders "nothing checked"
        // while the runtime keeps counting those kinds.
        if (Array.isArray(chosen) && chosen.length === 0 && Array.isArray(fallback)) return fallback;
        return chosen;
      };

      const save = async () => {
        if (!scope || Object.keys(draft).length === 0) return;
        setSaving(true);
        setFailed(false);
        try {
          const ops = Object.entries(draft).map(([key, val]) => {
            const path = key.split('.');
            const spec = FIELDS.find((f) => pathKey(f.path) === key);
            if (spec && spec.type === 'number') {
              if (val === '' || val === null || val === undefined) {
                return { op: 'unset', path };
              }
              const n = Number(val);
              if (!Number.isFinite(n)) return null;
              return { op: 'set', path, value: n };
            }
            if (spec && (spec.type === 'text' || spec.type === 'textarea' || spec.type === 'dynamic-select') && (val === '' || val === null || val === undefined)) {
              return { op: 'unset', path };
            }
            if (spec && spec.type === 'multicheck' && Array.isArray(val) && val.length === 0) {
              return { op: 'unset', path };
            }
            return { op: 'set', path, value: val };
          }).filter(Boolean);
          if (ops.length === 0) { setSaving(false); return; }
          const revision = scope.getSnapshot().revision;
          if (typeof scope.mutate === 'function') {
            await scope.mutate(ops, revision === undefined ? undefined : revision);
          } else if (connection && connection.api && connection.api.settings) {
            const response = await connection.api.settings.mutate({
              ns: NS,
              ops,
              ...(revision === undefined ? {} : { expectedRevision: revision }),
            });
            if (!response.result.ok) throw new Error('settings mutate failed');
          } else {
            throw new Error('no settings write channel available');
          }
          setDraft({});
          setSaved(true);
        } catch {
          setFailed(true);
        } finally {
          setSaving(false);
        }
      };

      const discard = () => {
        setDraft({});
        setSaved(false);
        setFailed(false);
      };

      // Render one group; fields cluster under optional `sub` sub-headings.
      const renderGroup = (group) => {
        const fields = FIELDS.filter((f) => f.group === group.id);
        if (fields.length === 0) return null;
        const subHeading = (title) => jsx('div', {
          style: { fontSize: 12, fontWeight: 600, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)', margin: '14px 0 6px' },
          children: title,
        });
        const children = [];
        let lastSub;
        for (const spec of fields) {
          if (spec.sub !== lastSub) {
            if (spec.sub !== undefined) children.push(subHeading(spec.sub));
            lastSub = spec.sub;
          }
          children.push(jsx(FieldRow, {
            key: pathKey(spec.path),
            spec,
            value: fieldValue(spec),
            draft,
            onChange: setField,
            modelOptions,
            selectedRoute,
          }));
        }
        return jsx('div', { key: group.id, style: { marginBottom: 20 }, children: [
          jsx('div', { style: { fontSize: 13, fontWeight: 600, lineHeight: '20px', color: 'var(--dsw-alias-label-primary)', margin: '0 0 10px' }, children: group.label }),
          ...children,
        ]});
      };

      const groups = GROUPS.map(renderGroup);

      const dirty = Object.keys(draft).length > 0;

      const footer = jsx('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginTop: 8 }, children: [
        jsx('button', {
          type: 'button',
          onClick: () => { void save(); },
          disabled: !dirty || saving || !writable,
          style: {
            height: 30, padding: '0 16px', borderRadius: 8, cursor: dirty && !saving && writable ? 'pointer' : 'default',
            border: '1px solid var(--dsw-alias-state-business-primary)',
            background: 'var(--dsw-alias-state-business-primary)',
            color: 'var(--dsw-alias-label-primary-inverted)',
            fontSize: 13, fontWeight: 500,
          },
          children: saving ? '保存中…' : '保存',
        }),
        jsx('button', {
          type: 'button',
          onClick: discard,
          disabled: !dirty || saving || !writable,
          style: {
            height: 30, padding: '0 16px', borderRadius: 8, cursor: dirty && !saving && writable ? 'pointer' : 'default',
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'transparent',
            color: 'var(--dsw-alias-label-primary)',
            fontSize: 13,
          },
          children: '放弃修改',
        }),
        saved ? jsx('span', { style: { fontSize: 12, color: 'var(--dsw-alias-state-success-primary)' }, children: '已保存（部分参数重启后生效）' }) : null,
        failed ? jsx('span', { style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' }, children: '保存失败' }) : null,
      ]});

      const displayVaultCount = vaultCount !== null
        ? vaultCount
        : (!vault.failed ? vault.totalMemories : null);

      const handleSelectTab = (nextTab) => {
        if (nextTab === activeTab) return;
        if (activeTab === 'vault' && vaultDirty) {
          setPendingTab(nextTab);
          return;
        }
        setPendingTab(null);
        setActiveTab(nextTab);
      };

      const tabBtnStyle = (active) => ({
        height: 32,
        padding: '0 12px',
        border: 'none',
        borderBottom: active ? '2px solid var(--dsw-alias-state-business-primary)' : '2px solid transparent',
        background: 'transparent',
        color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
        fontSize: 13,
        fontWeight: active ? 600 : 400,
        cursor: 'pointer',
      });

      const tabBar = jsx('div', {
        role: 'tablist',
        'aria-label': 'memory-lite 视图切换',
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          borderBottom: '1px solid var(--dsw-alias-border-l2)',
          marginBottom: 14,
        },
        children: [
          jsx('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': activeTab === 'settings',
            onClick: () => { handleSelectTab('settings'); },
            style: tabBtnStyle(activeTab === 'settings'),
            children: '设置',
          }),
          jsx('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': activeTab === 'vault',
            onClick: () => { handleSelectTab('vault'); },
            style: tabBtnStyle(activeTab === 'vault'),
            children: displayVaultCount !== null ? ('记忆库 (' + displayVaultCount + ')') : '记忆库',
          }),
        ],
      });

      const tabConfirmBar = pendingTab ? jsx('div', {
        role: 'alert',
        style: {
          marginBottom: 12,
          padding: '8px 10px',
          borderRadius: 6,
          border: '1px solid var(--dsw-alias-state-warning-primary, #d97706)',
          background: 'var(--dsw-alias-bg-secondary, rgba(217,119,6,0.08))',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 8,
        },
        children: [
          jsx('span', {
            style: { fontSize: 12, color: 'var(--dsw-alias-label-primary)' },
            children: '有未保存的记忆修改，确定放弃并离开？',
          }),
          jsx('div', {
            style: { display: 'flex', gap: 6 },
            children: [
              jsx('button', {
                type: 'button',
                onClick: () => {
                  const target = pendingTab;
                  setPendingTab(null);
                  setVaultDirty(false);
                  setActiveTab(target);
                },
                style: {
                  ...vaultBtnBase,
                  height: 24,
                  border: '1px solid var(--dsw-alias-state-error-primary)',
                  color: 'var(--dsw-alias-state-error-primary)',
                },
                children: '放弃并离开',
              }),
              jsx('button', {
                type: 'button',
                onClick: () => { setPendingTab(null); },
                style: { ...vaultBtnBase, height: 24 },
                children: '取消',
              }),
            ],
          }),
        ],
      }) : null;

      if (activeTab === 'vault') {
        // Older hosts cannot open a prefilled session; the button is hidden there.
        const ui = typeof workspaceUi === 'function' ? workspaceUi() : null;
        const organize = ui && typeof ui.startSession === 'function'
          ? () => {
              // Leaving would silently drop unsaved settings, and the new session would not see them.
              if (Object.keys(draft).length > 0) { setOrganizeBlocked(true); return; }
              ui.startSession(undefined, { prompt: ORGANIZE_PROMPT, whenDraftExists: 'append' });
              if (typeof close === 'function') close();
            }
          : undefined;
        return jsx('div', {
          children: [
            tabBar,
            tabConfirmBar,
            organizeBlocked && Object.keys(draft).length > 0 ? jsx('div', {
              role: 'alert',
              style: { ...warningStyle, marginBottom: 10 },
              children: '「设置」页有未保存的修改，请先保存或放弃，再整理记忆。',
            }) : null,
            jsx(MemoryVaultView, {
              connection,
              onDirtyChange: handleVaultDirtyChange,
              onTotalChange: handleVaultTotalChange,
              onOrganize: organize,
            }),
          ],
        });
      }

      if (loading) {
        return jsx('div', {
          children: [
            tabBar,
            jsx('div', { style: { fontSize: 13, color: 'var(--dsw-alias-label-tertiary)' }, children: '正在加载设置…' }),
          ],
        });
      }

      if (!writable) {
        return jsx('div', {
          children: [
            tabBar,
            jsx('div', { style: { fontSize: 13, color: 'var(--dsw-alias-label-tertiary)' }, children: '设置文档不可写（只读环境）。' }),
          ],
        });
      }

      const vaultBlock = jsx('div', { style: { marginBottom: 20 }, children: [
        jsx('div', { style: { fontSize: 13, fontWeight: 600, lineHeight: '20px', color: 'var(--dsw-alias-label-primary)', margin: '0 0 8px' }, children: `统一主题库概览（共 ${vault.totalMemories} 篇）` }),
        vault.failed
          ? jsx('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' }, children: '无法读取主题库状态（/memory-vault 失败）。' })
          : vault.topics.length === 0
            ? jsx('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' }, children: '当前记忆库为空。' })
            : jsx('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 }, children: vault.topics.map((t) =>
                jsx('span', {
                  key: t.topic,
                  style: {
                    fontSize: 12,
                    padding: '2px 8px',
                    borderRadius: 6,
                    fontFamily: 'var(--ds-font-family-code)',
                    border: '1px solid var(--dsw-alias-border-l2)',
                    color: t.isPrivate ? 'var(--dsw-alias-state-warning-primary, var(--dsw-alias-label-secondary))' : 'var(--dsw-alias-label-primary)',
                  },
                  children: `${t.topic} (${t.count})`,
                })) }),
        vault.privacy && (vault.privacy.restrictedProviders.length > 0 || vault.privacy.restrictedPaths.length > 0)
          ? jsx('div', {
              style: { fontSize: 11, lineHeight: '16px', color: 'var(--dsw-alias-label-tertiary)', marginTop: 8 },
              children: `受限出口保护：模型 [${vault.privacy.restrictedProviders.join(', ') || '无'}] · 目录 [${vault.privacy.restrictedPaths.join(', ') || '无'}]（在 cordis.patch.yml 中维护）`,
            })
          : null,
      ]});

      return jsx('div', { children: [
        tabBar,
        ...groups.filter(Boolean),
        vaultBlock,
        footer,
      ]});
    }

    // Services required across both dsh <= 0.1.5 and dsh >= 0.1.7. Settings
    // services (configForms in 0.1.7, settingsScope in 0.1.5) are resolved
    // dynamically inside resolveScope to preserve dual-engine compatibility.
    const inject = ['connection', 'slots'];

    function resolveDirectScope(ctx, defaultId, fallbackId) {
      if (!ctx || typeof ctx.get !== 'function') return null;

      // Branch 1: dsh >= 0.1.7 (configForms)
      const configForms = ctx.get('configForms');
      if (configForms && typeof configForms.get === 'function') {
        try {
          const desc = typeof configForms.describe === 'function' ? configForms.describe() : null;
          const snap = desc && typeof desc.getSnapshot === 'function' ? desc.getSnapshot() : null;
          const served = (snap && snap.view && Array.isArray(snap.view.namespaces))
            ? snap.view.namespaces.map((n) => n.ns)
            : [];
          if (fallbackId && served.includes(fallbackId) && !served.includes(defaultId)) {
            return configForms.get(fallbackId);
          }
        } catch (_) {}
        return configForms.get(defaultId);
      }

      // Branch 2: dsh <= 0.1.5 (settingsScope)
      const settingsScope = ctx.get('settingsScope');
      if (settingsScope && typeof settingsScope.bind === 'function') {
        return settingsScope.bind({ namespace: fallbackId || defaultId });
      }

      return null;
    }

    function createLazyScope(ctx, defaultId, fallbackId) {
      let target = resolveDirectScope(ctx, defaultId, fallbackId);
      const listeners = new Set();
      let unsubTarget = null;

      function ensureTarget() {
        if (!target) {
          target = resolveDirectScope(ctx, defaultId, fallbackId);
          if (target && typeof target.subscribe === 'function' && listeners.size > 0 && !unsubTarget) {
            unsubTarget = target.subscribe((snap) => {
              for (const l of listeners) l(snap);
            });
          }
        }
        return target;
      }

      return {
        getSnapshot: () => {
          const t = ensureTarget();
          if (t && typeof t.getSnapshot === 'function') {
            return t.getSnapshot();
          }
          return { status: 'loading', value: {}, revision: 0, writable: true };
        },
        subscribe: (cb) => {
          listeners.add(cb);
          const t = ensureTarget();
          if (t && typeof t.subscribe === 'function' && !unsubTarget) {
            unsubTarget = t.subscribe((snap) => {
              for (const l of listeners) l(snap);
            });
          }
          return () => {
            listeners.delete(cb);
            if (listeners.size === 0 && unsubTarget) {
              unsubTarget();
              unsubTarget = null;
            }
          };
        },
        mutate: async (ops, expectedRevision) => {
          const t = ensureTarget();
          if (t && typeof t.mutate === 'function') {
            return t.mutate(ops, expectedRevision);
          }
          throw new Error('settings scope not ready');
        },
      };
    }

    function resolveScope(ctx, defaultId, fallbackId) {
      return createLazyScope(ctx, defaultId, fallbackId);
    }

    function apply(ctx, config) {
      const connection = ctx.get('connection');
      const scope = resolveScope(ctx, 'memory-lite', NS);
      const agentDefaultScope = resolveScope(ctx, 'agent-default-model');

      ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register(
        {
          name: 'conversation.session.header.utilities',
          id: 'memory-lite-status',
          // -20 < open-in-app (-10): the status pill sits left of the
          // workspace open-in-app split button (Finder/VSCode/Xcode).
          order: -20,
          inject: () => ({
            connection: ctx.get('connection') || connection,
            locale: ctx.get('locale') || null,
            scope: resolveScope(ctx, 'memory-lite', NS),
          }),
        },
        StatusDot,
      ));

      ctx.slots.inject('settings.section', () => ctx.slots.register(
        {
          name: 'settings.section',
          id: 'memory-lite',
          order: 100,
          label: () => 'memory-lite',
          inject: () => ({
            connection: ctx.get('connection') || connection,
            scope: resolveScope(ctx, 'memory-lite', NS),
            agentDefaultScope: resolveScope(ctx, 'agent-default-model'),
            workspaceUi: () => ctx.get('uiWorkspace'),
          }),
        },
        SettingsPage,
      ));
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.__test = {
      renderMarkdown,
      renderInline,
      formatBytes,
      formatDateTime,
      stripStale,
      isStaleSummary,
      basenameNoExt,
      normalizeSavedContent,
      tooltipOf,
      langFromLocale,
    };
    return module.exports;
  },
});
