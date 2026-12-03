'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useAdoptPrehydrationValues } from '@/hooks/use-adopt-prehydration-values';
import { SprintableLogo } from '@/components/brand/sprintable-logo';
import { Button } from '@/components/ds/button';
import { Input } from '@/components/ds/input';

export default function ForgotPasswordPage() {
  const t = useTranslations('forgotPassword');
  const [email, setEmail] = useState('');
  const emailRef = useRef<HTMLInputElement>(null); // story 4937 — what was typed before the screen came alive is taken into the state once
  useAdoptPrehydrationValues([{ ref: emailRef, initial: '', set: setEmail }]);
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async () => {
    if (!email.trim()) return;
    setLoading(true);
    try {
      await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });
      setSubmitted(true);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted">
      <div className="w-full max-w-sm space-y-6 rounded-2xl bg-background p-4 shadow-lg sm:p-8">
        <div className="flex flex-col items-center gap-3 text-center">
          <SprintableLogo variant="stacked" className="text-foreground" markClassName="h-14" wordmarkClassName="h-5" />
          <h1 className="text-lg font-semibold text-foreground">{t('title')}</h1>
        </div>

        {submitted ? (
          <div className="space-y-4 text-center">
            <p className="text-sm text-muted-foreground">
              {t('sentMessage')}
            </p>
            <Link href="/login" className="flex touch:min-h-ds-touch items-center justify-center text-sm font-medium text-brand-text hover:text-ds-ink-2">
              {t('backToLogin')}
            </Link>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{t('instructions')}</p>
            <Input
              type="email"
              placeholder={t('emailPlaceholder')}
              autoComplete="email"
              ref={emailRef}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSubmit()}
              disabled={loading}
            />
            <Button
              variant="primary"
              size="lg"
              className="w-full"
              onClick={handleSubmit}
              disabled={loading || !email.trim()}
            >
              {loading ? t('sending') : t('submitButton')}
            </Button>
            <p className="text-center text-sm text-muted-foreground">
              <Link href="/login" className="inline-flex touch:min-h-ds-touch items-center font-medium text-brand-text hover:text-ds-ink-2">
                {t('backToLogin')}
              </Link>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
