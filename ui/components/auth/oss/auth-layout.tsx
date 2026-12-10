// Modified for Ostya-hunter. See NOTICE.
import { ReactNode } from "react";

import { ThemeSwitch } from "@/components/ThemeSwitch";

import { AuthBrand } from "./auth-brand";

interface AuthLayoutProps {
  title: string;
  footer?: ReactNode;
  children: ReactNode;
}

export const AuthLayout = ({ title, footer, children }: AuthLayoutProps) => {
  return (
    <main className="bg-bg-neutral-tertiary flex min-h-dvh flex-col items-center justify-center gap-6 px-4 py-10 sm:py-16">
      <AuthBrand />
      <div className="border-border-neutral-secondary bg-bg-neutral-secondary flex w-full max-w-md flex-col gap-5 rounded-xl border p-6 shadow-sm sm:p-8">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-text-neutral-primary text-xl font-semibold tracking-tight">
            {title}
          </h1>
          <ThemeSwitch aria-label="Toggle theme" />
        </div>
        {children}
      </div>
      {footer && <div>{footer}</div>}
    </main>
  );
};
