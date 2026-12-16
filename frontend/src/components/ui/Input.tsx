import { forwardRef, type InputHTMLAttributes } from 'react';
import { FIELD_BASE, FIELD_VARIANT, INPUT_SIZE, type FieldSize, type FieldVariant } from './fieldStyles';

export type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> & {
  /** "bold" = 2px border, 20px radius (like Select variant="bold"). */
  variant?: FieldVariant;
  /** sm = 44px / 14px text, md (default) = 48px / 15px text. */
  size?: FieldSize;
  /** w-full by default; pass false and your own width class (w-40, flex-1). */
  fullWidth?: boolean;
};

/** Shared text input: white background, neutral border, a visible focus ring
 *  (primary border + soft 3px ring), red when `aria-invalid`. Inside a
 *  `<Field>` it gets its hint/error linked automatically. */
const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ className = '', variant = 'default', size = 'md', fullWidth = true, ...rest }, ref) => (
    <input
      ref={ref}
      className={`${fullWidth ? 'w-full' : ''} ${FIELD_VARIANT[variant]} ${INPUT_SIZE[size]} ${FIELD_BASE} ${className}`}
      {...rest}
    />
  ),
);
Input.displayName = 'Input';

export default Input;
