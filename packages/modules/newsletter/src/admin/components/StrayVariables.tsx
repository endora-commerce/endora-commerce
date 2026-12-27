import { AlertTriangle } from 'lucide-react';
import { strayDirectives } from '@endora-commerce/email-components/directives/directive-engine';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';

/** Names the variables of an e-mail written without `var`, which every recipient would read as they stand (issue #3179). */
export function StrayVariables({ content }: { readonly content: unknown }): React.ReactNode {
  const t = useTranslation('newsletter');
  const stray = strayDirectives(content);
  if (stray.length === 0) return null;
  return (
    <Alert variant="warning">
      <AlertTriangle className="size-4" aria-hidden="true" />
      <AlertDescription>
        {t('email.strayVariables', { list: stray.join(', '), example: '{{var subscriber.email}}' })}
      </AlertDescription>
    </Alert>
  );
}
