/**
 * Client half of the Reporter reminder bundle: one settings page registered in
 * DSH Settings under "汇报提醒" / "Reporter reminder".
 *
 * Uses the host-provided React and the DSH configForms service; it imports no
 * Harness UI package and styles only with theme tokens.
 */
window.__ModuleLoader__.load({
  id: '@mng12345/dsh-reporter-reminder',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useSyncExternalStore, useState } = React

    const LOCALE_NS = 'reporterReminder'
    const ENTRY_ID = 'reporter-reminder'
    const FIELD = 'interval'
    const DEFAULT_INTERVAL = 5

    const DICTS = {
      zh: {
        pageLabel: '汇报提醒',
        intro: '对所有会话生效（包括主对话、侧边对话与各级子 Agent）：每条助手回复计一轮，无论是否调用工具。做满若干轮后，在下一条回复前插入提醒，让模型先写检查点再继续。只提醒，不拦截工具，也不检查模型是否照做。',
        fieldLabel: '每隔几轮思考提醒一次',
        fieldHint: '默认 5。只接受大于等于 2 的整数；保存后下一次检查就按新间隔判断。',
        current: '当前生效：每 {n} 轮',
        badgeDefault: '默认值',
        badgeOverride: '已自定义',
        save: '保存',
        saving: '保存中…',
        reset: '恢复默认',
        resetting: '恢复中…',
        saved: '已保存。下一次检查会使用新间隔。',
        resetDone: '已恢复默认设置。',
        invalid: '请输入大于等于 2 的整数。',
        saveFailed: '保存没有成功，请检查输入后重试。',
        resetFailed: '恢复默认没有成功，请重试。',
        loading: '正在读取设置…',
        unavailable: '当前无法读取这项设置。',
        notWritable: '当前配置不可写，暂时不能修改。',
      },
      en: {
        pageLabel: 'Reporter reminder',
        intro: 'Applies to all conversations, including main chats, side conversations and subagents at every depth. Every assistant reply counts as one round, whether or not it uses tools. After N rounds, a visible reminder asks the model to start its next reply with a checkpoint before continuing. It only reminds: tools are never blocked and the reply is not checked.',
        fieldLabel: 'Remind me every N thinking rounds',
        fieldHint: 'Default 5. Enter a whole number of at least 2; the next check uses the new interval after saving.',
        current: 'Currently active: every {n} rounds',
        badgeDefault: 'Default',
        badgeOverride: 'Custom',
        save: 'Save',
        saving: 'Saving…',
        reset: 'Restore default',
        resetting: 'Restoring…',
        saved: 'Saved. The next check will use the new interval.',
        resetDone: 'Restored the default setting.',
        invalid: 'Enter a whole number of at least 2.',
        saveFailed: 'The save did not succeed. Check the value and try again.',
        resetFailed: 'Restoring the default did not succeed. Try again.',
        loading: 'Reading settings…',
        unavailable: 'This setting cannot be read right now.',
        notWritable: 'This configuration is not writable right now.',
      },
    }

    const CARD = {
      display: 'flex',
      flexDirection: 'column',
      gap: 10,
      background: 'var(--dsw-alias-bg-layer-1)',
      border: '1px solid var(--dsw-alias-border-l1)',
      borderRadius: 12,
      padding: 16,
      boxSizing: 'border-box',
    }
    const HINT = {
      color: 'var(--dsw-alias-label-secondary)',
      fontSize: 12,
      lineHeight: 1.55,
    }
    const INPUT = {
      width: 130,
      boxSizing: 'border-box',
      background: 'var(--dsw-alias-bg-layer-2)',
      border: '1px solid var(--dsw-alias-border-l1)',
      borderRadius: 8,
      color: 'var(--dsw-alias-label-primary)',
      padding: '8px 10px',
      fontSize: 14,
    }
    const PRIMARY_BUTTON = {
      border: 'none',
      borderRadius: 8,
      padding: '8px 16px',
      cursor: 'pointer',
      fontSize: 13,
      background: 'var(--dsw-alias-brand-primary)',
      color: 'var(--dsw-alias-bg-base)',
    }
    const SUBTLE_BUTTON = {
      border: '1px solid var(--dsw-alias-border-l1)',
      borderRadius: 8,
      padding: '7px 14px',
      cursor: 'pointer',
      fontSize: 13,
      background: 'transparent',
      color: 'var(--dsw-alias-label-secondary)',
    }
    const BADGE = {
      display: 'inline-block',
      padding: '2px 8px',
      borderRadius: 999,
      background: 'var(--dsw-alias-bg-layer-2)',
      color: 'var(--dsw-alias-label-secondary)',
      fontSize: 11,
      fontWeight: 500,
    }
    const PAGE_CSS = `
.reporter-reminder-button { transition: filter 120ms ease, background-color 120ms ease, color 120ms ease, border-color 120ms ease; }
.reporter-reminder-primary:not(:disabled):hover { filter: brightness(1.08); }
.reporter-reminder-secondary:not(:disabled):hover {
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-l2);
}
.reporter-reminder-button:not(:disabled):active { filter: brightness(0.96); }
.reporter-reminder-primary:focus-visible,
.reporter-reminder-secondary:focus-visible,
#reporter-reminder-interval:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
`

    function format(template, n) {
      return template.replace('{n}', String(n))
    }

    function parseInterval(text) {
      const trimmed = String(text).trim()
      if (!/^\d+$/.test(trimmed)) return null
      const value = Number(trimmed)
      return Number.isSafeInteger(value) && value >= 2 ? value : null
    }

    function hasOwn(object, key) {
      return object !== null && typeof object === 'object'
        && Object.prototype.hasOwnProperty.call(object, key)
    }

    function makePage(form, t) {
      const subscribe = (listener) => form.subscribe(listener)
      const getSnapshot = () => form.getSnapshot()

      return function ReporterReminderSettingsPage() {
        const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
        const [draft, setDraft] = useState(null)
        const [pending, setPending] = useState('')
        const [note, setNote] = useState(null)

        const accepted = Number.isInteger(snapshot.value?.interval) && snapshot.value.interval >= 2
          ? snapshot.value.interval
          : DEFAULT_INTERVAL
        const text = draft === null ? String(accepted) : draft
        const overridden = hasOwn(snapshot.user, FIELD)

        if (snapshot.status === 'loading') {
          return h('p', { style: { ...HINT, margin: 0 } }, t('loading'))
        }
        if (snapshot.status === 'unavailable') {
          return h('p', { style: { ...HINT, margin: 0 } }, t('unavailable'))
        }

        const busy = pending !== ''
        const disabled = busy || !snapshot.writable

        async function save(event) {
          event?.preventDefault?.()
          if (disabled) return
          const value = parseInterval(text)
          if (value === null) {
            setNote({ text: t('invalid'), kind: 'invalid' })
            return
          }
          setPending('save')
          setNote(null)
          try {
            const ok = await form.set(FIELD, value)
            if (ok) {
              setDraft(null)
              setNote({ text: t('saved'), kind: 'success' })
            } else {
              setNote({ text: t('saveFailed'), kind: 'error' })
            }
          } catch {
            setNote({ text: t('saveFailed'), kind: 'error' })
          } finally {
            setPending('')
          }
        }

        async function restoreDefault() {
          if (disabled || !overridden) return
          setPending('reset')
          setNote(null)
          try {
            const ok = await form.unset(FIELD)
            if (ok) {
              setDraft(null)
              setNote({ text: t('resetDone'), kind: 'success' })
            } else {
              setNote({ text: t('resetFailed'), kind: 'error' })
            }
          } catch {
            setNote({ text: t('resetFailed'), kind: 'error' })
          } finally {
            setPending('')
          }
        }

        return h('div', {
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            padding: '4px 2px',
            maxWidth: 720,
          },
        },
        h('style', null, PAGE_CSS),
        h('p', {
          style: {
            margin: 0,
            color: 'var(--dsw-alias-label-secondary)',
            fontSize: 13,
            lineHeight: 1.65,
          },
        }, t('intro')),
        h('form', { style: CARD, onSubmit: save, noValidate: true },
          h('div', {
            style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
          },
          h('label', {
            htmlFor: 'reporter-reminder-interval',
            style: {
              fontWeight: 600,
              fontSize: 14,
              color: 'var(--dsw-alias-label-primary)',
            },
          }, t('fieldLabel')),
          h('span', { style: BADGE }, t(overridden ? 'badgeOverride' : 'badgeDefault'))),
          h('div', {
            style: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' },
          },
          h('input', {
            id: 'reporter-reminder-interval',
            type: 'text',
            inputMode: 'numeric',
            autoComplete: 'off',
            value: text,
            disabled,
            'aria-describedby': 'reporter-reminder-interval-hint reporter-reminder-interval-note',
            'aria-invalid': note?.kind === 'invalid' || undefined,
            style: INPUT,
            onChange: (event) => {
              setDraft(event.target.value)
              setNote(null)
            },
          }),
          h('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 13 } },
            format(t('current'), accepted))),
          h('span', { id: 'reporter-reminder-interval-hint', style: HINT }, t('fieldHint')),
          snapshot.writable
            ? null
            : h('span', { style: { ...HINT, color: 'var(--dsw-alias-state-warn-primary)' } }, t('notWritable')),
          h('div', {
            style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 2, flexWrap: 'wrap' },
          },
          h('button', {
            type: 'submit',
            className: 'reporter-reminder-button reporter-reminder-primary',
            disabled,
            style: { ...PRIMARY_BUTTON, opacity: disabled ? 0.55 : 1, cursor: disabled ? 'default' : 'pointer' },
          }, pending === 'save' ? t('saving') : t('save')),
          h('button', {
            type: 'button',
            className: 'reporter-reminder-button reporter-reminder-secondary',
            disabled: disabled || !overridden,
            onClick: restoreDefault,
            style: {
              ...SUBTLE_BUTTON,
              opacity: disabled || !overridden ? 0.55 : 1,
              cursor: disabled || !overridden ? 'default' : 'pointer',
            },
          }, pending === 'reset' ? t('resetting') : t('reset'))),
          h('span', {
            id: 'reporter-reminder-interval-note',
            role: note?.kind === 'invalid' || note?.kind === 'error' ? 'alert' : 'status',
            'aria-live': 'polite',
            style: {
              ...HINT,
              minHeight: 18,
              color: note?.kind === 'invalid' || note?.kind === 'error'
                ? 'var(--dsw-alias-state-error-primary)'
                : 'var(--dsw-alias-label-secondary)',
            },
          }, note?.text ?? '')))
      }
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(LOCALE_NS, DICTS), 'reporter-reminder: locale')
        const t = ctx.locale.bind(LOCALE_NS)
        const form = ctx.configForms.get(ENTRY_ID)
        const Page = makePage(form, t)

        ctx.effect(() => ctx.configForms.whileServed([ENTRY_ID], () =>
          ctx.slots.inject('settings.section', () => ctx.slots.register({
            name: 'settings.section',
            id: 'reporter-reminder',
            order: 920,
            label: () => t('pageLabel'),
            locale: LOCALE_NS,
          }, Page))), 'reporter-reminder: settings page')
      },
    }
  },
})
