"use client";

import type { ComponentProps } from "react";
import { useFormStatus } from "react-dom";
import { Loader2 } from "lucide-react";

/** A form's submit button that shows a spinner and locks while the form is being sent. */
export function SubmitButton({ children, disabled, ...rest }: Omit<ComponentProps<"button">, "type">) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending || disabled} aria-busy={pending || undefined} {...rest}>
      {pending && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
      {children}
    </button>
  );
}
