import { KeyboardEvent, useEffect, useRef, useState } from 'react'
import { stemLength } from './utils'

interface NameInputProps {
  initial: string
  isDir: boolean
  label: string
  placeholder?: string
  /** Local check, returns a message or null. */
  validate: (name: string) => string | null
  /** Resolves to an error message from the backend, or null when it worked. */
  onSubmit: (name: string) => Promise<string | null>
  onCancel: () => void
}

export default function NameInput({
  initial,
  isDir,
  label,
  placeholder,
  validate,
  onSubmit,
  onCancel
}: NameInputProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const submitting = useRef(false)
  const [value, setValue] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const errorId = useRef(
    `gameFilesNameError-${Math.random().toString(36).slice(2)}`
  )

  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.focus()
    input.setSelectionRange(0, stemLength(initial, isDir))
    // Only on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const submit = async () => {
    if (submitting.current) return
    const local = validate(value)
    if (local) {
      setError(local)
      return
    }
    if (value.trim() === initial) {
      onCancel()
      return
    }
    submitting.current = true
    const remote = await onSubmit(value.trim())
    submitting.current = false
    if (remote) {
      setError(remote)
      inputRef.current?.focus()
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Keep row shortcuts (arrows, Backspace, F2) out of the text field
    event.stopPropagation()
    if (event.key === 'Enter') {
      event.preventDefault()
      void submit()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      onCancel()
    }
  }

  return (
    <span className="gameFiles__nameEdit">
      <input
        ref={inputRef}
        className="gameFiles__nameInput"
        type="text"
        value={value}
        placeholder={placeholder}
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId.current : undefined}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => {
          setValue(event.target.value)
          if (error) setError(null)
        }}
        onKeyDown={onKeyDown}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onBlur={() => {
          // Alt-tabbing away shouldn't throw the edit away
          if (submitting.current || !document.hasFocus()) return
          onCancel()
        }}
      />
      {error && (
        <span
          id={errorId.current}
          className="gameFiles__nameError"
          role="alert"
        >
          {error}
        </span>
      )}
    </span>
  )
}
