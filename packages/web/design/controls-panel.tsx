import { type MouseEvent, useEffect, useState } from 'react'

import { cn } from '@/lib/utils'

import { cloneJson } from './patch'
import { activeOption, emptyValue, type FormNode, type Scalar } from './schema-form'

type Path = Array<string | number>

export function getAt(value: unknown, path: Path): unknown {
  return path.reduce<unknown>((acc, key) => (acc == null ? undefined : (acc as Record<string | number, unknown>)[key]), value)
}

/** Immutable set; `undefined` deletes an object key or removes an array item. */
export function setAt(value: unknown, path: Path, next: unknown): unknown {
  if (path.length === 0) return next
  const [head, ...rest] = path
  if (Array.isArray(value)) {
    const copy = [...value]
    if (rest.length === 0 && next === undefined) copy.splice(head as number, 1)
    else copy[head as number] = setAt(copy[head as number], rest, next)
    return copy
  }
  const obj = { ...((value && typeof value === 'object' ? value : {}) as Record<string, unknown>) }
  if (rest.length === 0 && next === undefined) delete obj[head as string]
  else obj[head as string] = setAt(obj[head as string], rest, next)
  return obj
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const label = (v: Scalar) => (v === null ? 'null' : String(v))

const SEG = 'inline-flex flex-wrap gap-0.5 rounded-md border border-border bg-background p-0.5'
const SEG_BTN = 'rounded px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground aria-pressed:shadow-[inset_0_0_0_1px_var(--border)]'
const INPUT = 'w-full min-w-0 rounded-md border border-border bg-background px-2 py-1 text-xs outline-none focus:border-primary'
const SMALL_BTN = 'rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground'

interface FieldProps {
  node: FormNode
  value: unknown
  base: unknown
  path: Path
  name: string
  required: boolean
  depth: number
  onChange: (path: Path, next: unknown) => void
}

/** Buttons inside a `<summary>` must not also toggle the section open or closed. */
function inSummary(action: () => void) {
  return (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    action()
  }
}

function ChangedDot({ changed, onReset, path }: { changed: boolean; onReset: () => void; path: string }) {
  if (!changed) return <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full shadow-[inset_0_0_0_1px_var(--border)]" />
  return (
    <button
      type="button"
      title={`Changed — reset ${path}`}
      aria-label={`Reset ${path}`}
      onClick={inSummary(onReset)}
      className="size-1.5 shrink-0 rounded-full bg-primary"
    />
  )
}

function TextInput({ value, long, onCommit, ariaLabel }: { value: string; long: boolean; onCommit: (v: string) => void; ariaLabel: string }) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const props = {
    'aria-label': ariaLabel,
    value: draft,
    onChange: (e: { target: { value: string } }) => {
      setDraft(e.target.value)
      onCommit(e.target.value)
    },
    className: cn(INPUT, long && 'min-h-14 resize-y leading-snug'),
  }
  return long ? <textarea rows={2} {...props} /> : <input {...props} />
}

/** Keeps the typed text locally so clearing or typing "-" doesn't snap back; commits only valid numbers. */
function NumberInput({ value, integer, onCommit, ariaLabel }: { value: number | undefined; integer: boolean; onCommit: (v: number) => void; ariaLabel: string }) {
  const text = value === undefined ? '' : String(value)
  const [draft, setDraft] = useState(text)
  useEffect(() => setDraft((d) => (Number(d) === value && d.trim() !== '' ? d : text)), [text, value])
  const parse = (raw: string) => {
    if (raw.trim() === '') return undefined
    const n = Number(raw)
    return Number.isFinite(n) && (!integer || Number.isInteger(n)) ? n : undefined
  }
  return (
    <input
      aria-label={ariaLabel}
      type="number"
      step={integer ? 1 : 'any'}
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value)
        const n = parse(e.target.value)
        if (n !== undefined && n !== value) onCommit(n)
      }}
      onBlur={() => {
        if (parse(draft) === undefined) setDraft(text)
      }}
      className={cn(INPUT, 'font-mono')}
    />
  )
}

function JsonInput({ value, onCommit, ariaLabel }: { value: unknown; onCommit: (v: unknown) => void; ariaLabel: string }) {
  const text = JSON.stringify(value ?? null, null, 2)
  const [draft, setDraft] = useState(text)
  const [error, setError] = useState<string>()
  useEffect(() => setDraft(text), [text])
  return (
    <div className="flex flex-col gap-1">
      <textarea
        aria-label={ariaLabel}
        rows={3}
        value={draft}
        spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          try {
            onCommit(JSON.parse(draft))
            setError(undefined)
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err))
          }
        }}
        className={cn(INPUT, 'font-mono')}
      />
      {error ? <span className="text-[11px] text-danger">{error}</span> : null}
    </div>
  )
}

function Control({ node, value, base, path, name, depth, onChange }: Omit<FieldProps, 'required'>) {
  const id = path.join('.')
  switch (node.kind) {
    case 'boolean':
      return (
        <button
          type="button"
          role="switch"
          aria-checked={value === true}
          aria-label={id}
          onClick={() => onChange(path, !(value === true))}
          className={cn('relative h-[17px] w-[30px] shrink-0 rounded-full transition-colors', value === true ? 'bg-primary' : 'bg-muted-foreground/40')}
        >
          <span className={cn('absolute top-[2px] size-[13px] rounded-full bg-white transition-[left]', value === true ? 'left-[15px]' : 'left-[2px]')} />
        </button>
      )
    case 'enum':
      return (
        <div role="group" aria-label={id} className={SEG}>
          {node.values.map((v) => (
            <button key={label(v)} type="button" aria-pressed={value === v} onClick={() => onChange(path, v)} className={SEG_BTN}>
              {label(v)}
            </button>
          ))}
        </div>
      )
    case 'set': {
      const list = Array.isArray(value) ? (value as string[]) : []
      return (
        <div role="group" aria-label={id} className={SEG}>
          {node.values.map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={list.includes(v)}
              onClick={() => onChange(path, list.includes(v) ? list.filter((x) => x !== v) : node.values.filter((x) => x === v || list.includes(x)))}
              className={SEG_BTN}
            >
              {v}
            </button>
          ))}
        </div>
      )
    }
    case 'string':
      return <TextInput ariaLabel={id} value={typeof value === 'string' ? value : ''} long={node.long} onCommit={(v) => onChange(path, v)} />
    case 'number':
      return (
        <NumberInput ariaLabel={id} integer={node.integer} value={typeof value === 'number' ? value : undefined} onCommit={(v) => onChange(path, v)} />
      )
    case 'union': {
      const i = activeOption(node, value)
      const opt = node.options[i]!
      const nested = !(opt.node.kind === 'enum' && opt.node.values.length === 1)
      return (
        <div className="flex min-w-0 flex-col gap-2">
          <div role="group" aria-label={id} className={SEG}>
            {node.options.map((o, j) => (
              <button
                key={o.label}
                type="button"
                aria-pressed={j === i}
                onClick={() => j !== i && onChange(path, o.node.kind === 'enum' && o.node.values.length === 1 ? o.node.values[0] : emptyValue(o.node))}
                className={SEG_BTN}
              >
                {o.label}
              </button>
            ))}
          </div>
          {nested ? <Control node={opt.node} value={value} base={opt.match(base) ? base : undefined} path={path} name={name} depth={depth} onChange={onChange} /> : null}
        </div>
      )
    }
    case 'object':
      return (
        <div className={cn('flex min-w-0 flex-col gap-2', depth > 0 && 'border-l border-border pl-2.5')}>
          {node.fields.map((f) => (
            <Field
              key={f.key}
              node={f.node}
              value={getAt(value, [f.key])}
              base={getAt(base, [f.key])}
              path={[...path, f.key]}
              name={f.key}
              required={f.required}
              depth={depth + 1}
              onChange={onChange}
            />
          ))}
        </div>
      )
    case 'array': {
      const list = Array.isArray(value) ? value : []
      return (
        <div className="flex min-w-0 flex-col gap-1.5">
          {list.map((item, i) => (
            <div key={i} className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border bg-background/60 p-2">
              <div className="flex items-center gap-2">
                <span className="truncate font-mono text-[11px] text-muted-foreground">
                  {i}
                  {itemHint(item)}
                </span>
                <button type="button" aria-label={`Remove ${id}.${i}`} onClick={() => onChange([...path, i], undefined)} className={cn(SMALL_BTN, 'ml-auto')}>
                  ×
                </button>
              </div>
              <Control node={node.item} value={item} base={getAt(base, [i])} path={[...path, i]} name={String(i)} depth={depth + 1} onChange={onChange} />
            </div>
          ))}
          {list.length === 0 ? <span className="text-[11px] text-muted-foreground">empty</span> : null}
          <div>
            <button
              type="button"
              onClick={() => onChange(path, [...list, list.length ? cloneItem(list[list.length - 1], list) : emptyValue(node.item)])}
              className={cn(SMALL_BTN, 'border border-border')}
            >
              + add {name}
            </button>
          </div>
        </div>
      )
    }
    case 'json':
      return <JsonInput ariaLabel={id} value={value} onCommit={(v) => onChange(path, v)} />
  }
}

/** Copy the last item for "+ add", renaming its key-like field so list keys stay unique. */
export function cloneItem(item: unknown, list: readonly unknown[]): unknown {
  const copy = cloneJson(item)
  if (!copy || typeof copy !== 'object' || Array.isArray(copy)) return copy
  const o = copy as Record<string, unknown>
  const field = ['id', 'name', 'code'].find((k) => typeof o[k] === 'string')
  if (!field) return copy
  const taken = new Set(list.map((x) => (x && typeof x === 'object' ? (x as Record<string, unknown>)[field] : undefined)))
  const stem = String(o[field]).replace(/-\d+$/, '')
  let n = 2
  while (taken.has(`${stem}-${n}`)) n++
  o[field] = `${stem}-${n}`
  return o
}

function itemHint(item: unknown): string {
  if (!item || typeof item !== 'object') return ''
  const o = item as Record<string, unknown>
  const hint = o.id ?? o.name ?? o.code ?? o.file ?? o.label
  return typeof hint === 'string' ? ` · ${hint}` : ''
}

function Field(props: FieldProps) {
  const { node, value, base, path, name, required, depth, onChange } = props
  const id = path.join('.')
  const [open, setOpen] = useState(true)
  const changed = !same(value, base)
  const reset = () => onChange(path, cloneJson(base))
  const block = node.kind === 'object' || node.kind === 'array' || node.kind === 'union' || node.kind === 'json'
  const head = (
    <span className="flex min-w-0 items-center gap-1.5 font-mono text-[11.5px] text-muted-foreground" title={id}>
      <ChangedDot changed={changed} onReset={reset} path={id} />
      <span className="truncate">{name}</span>
      {!required && value !== undefined ? (
        <button type="button" aria-label={`Unset ${id}`} title="Optional — remove" onClick={inSummary(() => onChange(path, undefined))} className={SMALL_BTN}>
          ×
        </button>
      ) : null}
    </span>
  )
  const body =
    !required && value === undefined ? (
      <button type="button" onClick={() => onChange(path, emptyValue(node))} className={cn(SMALL_BTN, 'self-start')}>
        unset · add
      </button>
    ) : (
      <Control node={node} value={value} base={base} path={path} name={name} depth={depth} onChange={onChange} />
    )
  if (block && depth <= 2) {
    return (
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} data-path={id} className="group min-w-0">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 py-0.5 [&::-webkit-details-marker]:hidden">
          {head}
          <span className="text-[10px] text-muted-foreground group-open:rotate-90">›</span>
        </summary>
        <div className="mt-1.5">{body}</div>
      </details>
    )
  }
  return (
    <div data-path={id} className={cn('grid min-w-0 items-center gap-2', block ? 'grid-cols-1' : 'grid-cols-[minmax(0,104px)_minmax(0,1fr)]')}>
      {head}
      <div className="min-w-0">{body}</div>
    </div>
  )
}

/** The generated form for one scenario's data. */
export function ControlsForm({ node, value, base, onChange }: { node: FormNode; value: unknown; base: unknown; onChange: (next: unknown) => void }) {
  const apply = (path: Path, next: unknown) => onChange(setAt(value, path, next))
  if (node.kind === 'object') {
    return (
      <div className="flex flex-col gap-2.5">
        {node.fields.map((f) => (
          <Field
            key={f.key}
            node={f.node}
            value={getAt(value, [f.key])}
            base={getAt(base, [f.key])}
            path={[f.key]}
            name={f.key}
            required={f.required}
            depth={0}
            onChange={apply}
          />
        ))}
      </div>
    )
  }
  return <Control node={node} value={value} base={base} path={[]} name="data" depth={0} onChange={apply} />
}
