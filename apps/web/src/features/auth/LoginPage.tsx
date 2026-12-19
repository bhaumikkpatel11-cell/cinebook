import { useState, type FormEvent } from 'react';
import { AuthResponse, LoginBody, SignupBody } from '@cinebook/contracts/auth';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { AsciiArt, Button, Card, DotHeading, Field, Input, Logo } from '@/design/components';
import { apiFetch } from '@/lib/api/client';
import { isApiError } from '@/lib/api/errors';
import { scheduleProactiveRefresh } from '@/lib/auth/refresh';
import { useAuthStore } from '@/lib/auth/store';
import { applyTheme, getInitialTheme, saveTheme } from '@/lib/theme';

type AuthTab = 'signin' | 'signup';

function sanitizeNext(raw: string | null): string {
  if (!raw) return '/';
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
  return '/';
}

export default function LoginPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const setSession = useAuthStore((s) => s.setSession);

  const [tab, setTab] = useState<AuthTab>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const nextUrl = sanitizeNext(searchParams.get('next'));

  const switchTab = (nextTab: AuthTab) => {
    setTab(nextTab);
    setFieldErrors({});
    setServerError(null);
  };

  const toggleTheme = () => {
    const current = getInitialTheme();
    const next = current === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    saveTheme(next);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFieldErrors({});
    setServerError(null);

    if (tab === 'signin') {
      const parsed = LoginBody.safeParse({ email, password });
      if (!parsed.success) {
        const errors: Record<string, string> = {};
        for (const issue of parsed.error.issues) {
          errors[String(issue.path[0] ?? 'form')] = issue.message;
        }
        setFieldErrors(errors);
        return;
      }

      setSubmitting(true);
      try {
        const auth = await apiFetch('/auth/login', {
          method: 'POST',
          body: parsed.data,
          schema: AuthResponse,
        });
        setSession(auth);
        scheduleProactiveRefresh(auth.expiresIn);
        navigate(nextUrl, { replace: true });
      } catch (err) {
        if (isApiError(err)) {
          if (err.status === 429) {
            const sec = err.retryAfterSec ?? 60;
            setServerError(`Too many attempts. Try again in ${sec} seconds.`);
          } else if (err.code === 'INVALID_CREDENTIALS') {
            setServerError('Invalid email or password.');
          } else {
            setServerError(err.message);
          }
        } else {
          setServerError('Unable to sign in. Please try again.');
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const parsed = SignupBody.safeParse({ name, email, password });
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        errors[String(issue.path[0] ?? 'form')] = issue.message;
      }
      setFieldErrors(errors);
      return;
    }

    setSubmitting(true);
    try {
      const auth = await apiFetch('/auth/signup', {
        method: 'POST',
        body: parsed.data,
        schema: AuthResponse,
      });
      setSession(auth);
      scheduleProactiveRefresh(auth.expiresIn);
      navigate(nextUrl, { replace: true });
    } catch (err) {
      if (isApiError(err)) {
        if (err.status === 429) {
          const sec = err.retryAfterSec ?? 60;
          setServerError(`Too many attempts. Try again in ${sec} seconds.`);
        } else if (err.code === 'EMAIL_TAKEN') {
          setServerError('An account with that email already exists.');
        } else {
          setServerError(err.message);
        }
      } else {
        setServerError('Unable to create account. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen grid grid-cols-1 lg:grid-cols-[1.1fr_0.9fr]">
      {/* Left branding panel */}
      <div className="flex flex-col justify-between p-8 sm:p-12">
        <Link to="/" className="inline-flex min-h-11 w-fit items-center">
          <Logo />
        </Link>

        <div className="hidden items-center justify-center py-8 lg:flex">
          <AsciiArt variant="seat" />
        </div>

        <DotHeading as="h1" className="text-[clamp(2.2rem,4vw,3.6rem)]">
          YOUR SEAT
          <br />
          IS WAITING
          <span className="text-text">.</span>
        </DotHeading>
      </div>

      {/* Right form card */}
      <div className="flex items-center justify-center p-6 sm:p-12">
        <Card radius="lg" className="w-full max-w-md p-7 sm:p-9">
          {/* Segmented tabs */}
          <div
            role="tablist"
            aria-label="Authentication mode"
            className="grid grid-cols-2 rounded-full border border-line bg-bg p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'signin'}
              onClick={() => switchTab('signin')}
              className={[
                'min-h-11 rounded-full text-sm font-semibold transition cursor-pointer',
                tab === 'signin' ? 'bg-surface-2 text-text' : 'text-muted hover:text-text',
              ].join(' ')}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'signup'}
              onClick={() => switchTab('signup')}
              className={[
                'min-h-11 rounded-full text-sm font-semibold transition cursor-pointer',
                tab === 'signup' ? 'bg-surface-2 text-text' : 'text-muted hover:text-text',
              ].join(' ')}
            >
              Create account
            </button>
          </div>

          <DotHeading as="h2" className="mt-7 text-3xl">
            {tab === 'signin' ? 'WELCOME BACK' : 'JOIN CINEBOOK'}
          </DotHeading>

          <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4" noValidate>
            {tab === 'signup' ? (
              <Field label="Name" error={fieldErrors.name}>
                {(props) => (
                  <Input
                    {...props}
                    autoComplete="name"
                    placeholder="Aarav Kumar"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    hasError={Boolean(fieldErrors.name)}
                  />
                )}
              </Field>
            ) : null}

            <Field label="Email" error={fieldErrors.email}>
              {(props) => (
                <Input
                  {...props}
                  type="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  hasError={Boolean(fieldErrors.email)}
                />
              )}
            </Field>

            <Field label="Password" error={fieldErrors.password}>
              {(props) => (
                <Input
                  {...props}
                  type="password"
                  autoComplete={tab === 'signin' ? 'current-password' : 'new-password'}
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  hasError={Boolean(fieldErrors.password)}
                />
              )}
            </Field>

            {serverError ? (
              <p
                role="alert"
                className="rounded-[12px] border border-red/40 bg-red/10 px-3.5 py-2.5 text-sm text-red"
              >
                {serverError}
              </p>
            ) : null}

            <Button
              type="submit"
              variant="primary"
              size="lg"
              disabled={submitting}
              className="mt-2 w-full"
            >
              {submitting
                ? tab === 'signin'
                  ? 'Signing in…'
                  : 'Creating account…'
                : tab === 'signin'
                  ? 'Sign in'
                  : 'Create account'}
            </Button>
          </form>

          <div className="mt-4 flex items-center justify-between text-xs text-muted">
            <Link to="/" className="hover:text-text underline underline-offset-4">
              Back to movies
            </Link>
            <button
              type="button"
              onClick={toggleTheme}
              className="hover:text-text underline underline-offset-4 cursor-pointer"
            >
              Switch theme
            </button>
          </div>

          <div className="mt-6 rounded-[14px] border border-dashed border-line-strong bg-bg/60 p-4 text-xs leading-relaxed text-muted">
            Demo account for recruiters: <strong className="text-text">demo@cinebook.dev</strong> ·
            password shown on the README
          </div>
        </Card>
      </div>
    </div>
  );
}
