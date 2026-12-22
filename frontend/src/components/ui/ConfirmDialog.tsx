import type { ReactNode } from 'react';
import Modal from './Modal';
import Button from './Button';

/** "Are you sure?" built on Modal — the app never uses the browser's
 *  `confirm()`. Cancel is the safe default; `tone="danger"` paints the
 *  confirm button red. While `loading`, the confirm button spins and the
 *  dialog can't be dismissed. Extra content (a reason textarea) goes in
 *  `children`, under the text. */
export default function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  text,
  confirmLabel = 'Təsdiqlə',
  cancelLabel = 'Ləğv et',
  tone = 'default',
  loading = false,
  confirmDisabled = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  text?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
  loading?: boolean;
  confirmDisabled?: boolean;
  children?: ReactNode;
}) {
  const close = () => {
    if (!loading) onClose();
  };
  return (
    <Modal open={open} onClose={close} title={title}>
      {text && <div className="text-body-sm leading-relaxed text-text-700 [overflow-wrap:anywhere]">{text}</div>}
      {children && <div className={text ? 'mt-4' : ''}>{children}</div>}
      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="secondary" size="sm" onClick={close} disabled={loading}>
          {cancelLabel}
        </Button>
        <Button
          type="button"
          variant={tone === 'danger' ? 'danger' : 'primary'}
          size="sm"
          loading={loading}
          disabled={confirmDisabled}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}
