import { ADMIN_TEXT_KEYS } from '~/utils/adminTextKeys';

/**
 * The admin utils build some labels and messages in English (they run outside
 * components). This translates one of them at display time; text it does not
 * know is shown as it is.
 */
export function useAdminText() {
  const { t } = useI18n();
  return (text: string | null | undefined): string => {
    if (!text) return text ?? '';
    const key = ADMIN_TEXT_KEYS[text];
    return key ? t(key) : text;
  };
}
