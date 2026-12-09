import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent } from 'react';
import {
  editOperator, finishOperator, getOperator, isValidOperator,
  MAX_OPERATOR_LENGTH, normalizeOperator, operatorPromptOpen, subscribeOperator,
} from '../lib/operator';
import './OperatorIdentity.css';

function OperatorDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const inputId = useId();
  const [initial] = useState(getOperator);
  const [name, setName] = useState(initial);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => element?.close();
  }, []);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = normalizeOperator(name);
    if (!isValidOperator(next)) {
      setError(`请输入姓名，最多 ${MAX_OPERATOR_LENGTH} 个字符。`);
      return;
    }
    finishOperator(next);
  }

  return <dialog
    ref={dialog}
    className="operator-dialog"
    aria-labelledby={titleId}
    aria-describedby={descriptionId}
    onCancel={event => { event.preventDefault(); finishOperator(null); }}
  >
    <form onSubmit={save} noValidate>
      <h2 id={titleId}>{initial ? '切换操作人' : '填写操作人'}</h2>
      <p id={descriptionId}>姓名用于标记此设备保存的打印订单。</p>
      <label htmlFor={inputId}>姓名</label>
      <input
        id={inputId}
        value={name}
        autoComplete="name"
        maxLength={MAX_OPERATOR_LENGTH}
        required
        aria-invalid={Boolean(error)}
        onChange={event => { setName(event.target.value); setError(''); }}
      />
      {error && <p className="operator-error" role="alert">{error}</p>}
      <div className="operator-actions">
        <button type="button" onClick={() => finishOperator(null)}>取消</button>
        <button type="submit" className="operator-save">保存姓名</button>
      </div>
    </form>
  </dialog>;
}

export function OperatorIdentity() {
  const open = useSyncExternalStore(subscribeOperator, operatorPromptOpen, () => false);
  return open ? <OperatorDialog /> : null;
}

export function OperatorBadge({ className }: { className?: string }) {
  const name = useSyncExternalStore(subscribeOperator, getOperator, () => '');
  return <button
    type="button"
    className={className ? `operator-badge ${className}` : 'operator-badge'}
    onClick={() => void editOperator()}
  >{name ? `操作人：${name}` : '设置操作人'}</button>;
}
