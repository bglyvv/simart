import { AlertCircle, RotateCw } from 'lucide-react';
import Button from './Button';

/** A load that failed: an Azerbaijani message (never the backend's English
 *  text) and, with `onRetry`, a "Yenidən cəhd et" button. `retrying` spins
 *  the button while the retry runs. */
export default function ErrorState({
  message = 'Məlumat yüklənmədi.',
  onRetry,
  retrying = false,
  retryLabel = 'Yenidən cəhd et',
  className = '',
  inline = false,
}: {
  message?: string;
  onRetry?: () => void;
  retrying?: boolean;
  retryLabel?: string;
  className?: string;
  /** Left-aligned and compact, for a line inside a card. */
  inline?: boolean;
}) {
  return (
    <div
      role="alert"
      className={`flex gap-3 ${inline ? 'flex-wrap items-center' : 'flex-col items-center py-8 text-center'} ${className}`}
    >
      <p className="flex items-center gap-2 text-body-sm font-medium text-error">
        <AlertCircle size={16} aria-hidden className="shrink-0" />
        {message}
      </p>
      {onRetry && (
        <Button type="button" variant="secondary" size="sm" onClick={onRetry} loading={retrying}>
          <RotateCw size={15} aria-hidden />
          {retryLabel}
        </Button>
      )}
    </div>
  );
}
