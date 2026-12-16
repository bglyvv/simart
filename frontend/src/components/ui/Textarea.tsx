import { forwardRef, type TextareaHTMLAttributes } from 'react';
import { FIELD_BASE, FIELD_VARIANT, TEXTAREA_SIZE, type FieldSize, type FieldVariant } from './fieldStyles';

export type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  variant?: FieldVariant;
  size?: FieldSize;
  fullWidth?: boolean;
  /** Let the user drag the height. Off by default, like the old hand-made ones. */
  resizable?: boolean;
};

/** Multi-line twin of `<Input>`: same border, focus ring and invalid state. */
const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className = '', variant = 'default', size = 'md', fullWidth = true, resizable = false, rows = 3, ...rest }, ref) => (
    <textarea
      ref={ref}
      rows={rows}
      className={`block ${fullWidth ? 'w-full' : ''} ${resizable ? 'resize-y' : 'resize-none'} ${FIELD_VARIANT[variant]} ${TEXTAREA_SIZE[size]} ${FIELD_BASE} ${className}`}
      {...rest}
    />
  ),
);
Textarea.displayName = 'Textarea';

export default Textarea;
