// Kişisel kurulum açılışı (`EDA_ENV=personal`): giriş, kayıt ve doğrulama ekranlarının yerine geçer. Yerel
// tek kullanıcı oturumu açılır; API anahtarı henüz yoksa ayarların API anahtarı bölümüne gidilir.
// Başka ortamlarda sayfa yoktur (404).
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { readEdaEnv } from '../../../config/env.ts';
import { PersonalStart } from '../../../features/personal/personal-start.tsx';
import { safeNext } from '../../../lib/safe-next.ts';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('personal.start'))('title') };
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (readEdaEnv() !== 'personal') notFound();
  const raw = (await searchParams).sonraki;
  return <PersonalStart next={safeNext(typeof raw === 'string' ? raw : null)} />;
}
