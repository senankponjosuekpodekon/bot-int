import type { Metadata } from 'next';
import IntlProvider from '@/components/IntlProvider';
import LandingPageContent from '@/components/LandingPageContent';
import enMessages from '@/messages/en.json';

export const metadata: Metadata = {
  alternates: {
    canonical: '/',
    languages: {
      'en-US': '/',
      'fr-FR': '/fr',
      'de-DE': '/de',
      'ar-AE': '/ar',
      'x-default': '/',
    },
  },
};

export default function LandingPage() {
  return (
    <IntlProvider locale="en" messages={enMessages}>
      <LandingPageContent locale="en" />
    </IntlProvider>
  );
}
