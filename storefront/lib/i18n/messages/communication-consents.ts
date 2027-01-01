import { defineMessages } from './define';

/**
 * The `communicationConsents` namespace (`specs/215-product-reviews/`
 * contracts/communication-consents.md §7, §9.5): the withdrawal link of an e-mail sent on a consent, the
 * page of a link that no longer works, and the customer's own list in the account. A consent's own text
 * and name are the module's that asked for it.
 */
export const communicationConsents = defineMessages({
  'en-US': {
    'communicationConsents.privacyPolicy': 'Privacy policy (opens in a new tab)',
    'communicationConsents.withdraw.title': 'Withdraw your consent',
    'communicationConsents.withdraw.heading': 'Stop these e-mails?',
    'communicationConsents.withdraw.body':
      'Withdraw your consent and we will stop sending you the kind of e-mail this link came in. Nothing changes until you press the button.',
    'communicationConsents.withdraw.submit': 'Withdraw consent',
    'communicationConsents.withdraw.pending': 'Withdrawing…',
    'communicationConsents.withdraw.doneHeading': 'Your consent is withdrawn',
    'communicationConsents.withdraw.doneBody': 'We will not send you these e-mails any more.',
    'communicationConsents.withdraw.unavailable':
      "We couldn't withdraw your consent just now. Nothing has changed — please try again.",
    'communicationConsents.withdraw.expiredHeading': 'Please open the link again',
    'communicationConsents.withdraw.expiredBody':
      'Pressing the button did not withdraw your consent, because this page was open for too long or your browser blocks cookies. Open the link in your e-mail again and press the button. If you see this message again, allow cookies for this store first.',
    'communicationConsents.withdrawInvalid.title': 'This link no longer works',
    'communicationConsents.withdrawInvalid.heading': 'This link no longer works',
    'communicationConsents.withdrawInvalid.body':
      'The link you followed to stop these e-mails no longer works. You can still choose which e-mails you receive: sign in and your e-mail consents open straight away.',
    'communicationConsents.withdrawInvalid.bodySignedIn':
      'The link you followed to stop these e-mails no longer works. You can still choose which e-mails you receive in your e-mail consents.',
    'communicationConsents.withdrawInvalid.bodyNoAccess':
      'The link you followed to stop these e-mails no longer works. Your account has no access to this store, so please contact the store to withdraw your consent.',
    'communicationConsents.withdrawInvalid.signIn': 'Sign in to manage e-mail consents',
    'communicationConsents.withdrawInvalid.manage': 'Manage e-mail consents',
    'communicationConsents.withdrawInvalid.forgotPassword': 'Forgot your password?',
    'communicationConsents.list.heading': 'E-mail consents',
    'communicationConsents.list.intro': 'You agreed to receive the e-mails below. You can withdraw each consent at any time.',
    'communicationConsents.list.empty': "You haven't agreed to receive any e-mails.",
    'communicationConsents.list.grantedCheckout': 'Given on {date}, at checkout',
    'communicationConsents.list.grantedAccount': 'Given on {date}, in your account',
    'communicationConsents.list.granted': 'Given on {date}',
    'communicationConsents.list.shop': 'Shop: {shop}',
    'communicationConsents.list.withdraw': 'Withdraw',
    'communicationConsents.list.withdrawNamed': 'Withdraw: {label}',
    'communicationConsents.list.withdrawNamedShop': 'Withdraw: {label}, {shop}',
    'communicationConsents.list.withdrawn': 'Your consent is withdrawn.',
    'communicationConsents.list.loadError': "We couldn't load your consents.",
    'communicationConsents.list.retry': 'Try again',
    'communicationConsents.list.proofKept.address':
      'If your account is deleted, the shop keeps a record of these consents: their wording, their dates and your e-mail address in encrypted form.',
    'communicationConsents.list.proofKept.noAddress':
      'If your account is deleted, the shop keeps a record of these consents: their wording and their dates.',
    'communicationConsents.list.proofKept.period.one':
      'It is kept for {count} year, counted from the end of the year in which the consent ended or the last e-mail was sent.',
    'communicationConsents.list.proofKept.period.few':
      'It is kept for {count} years, counted from the end of the year in which the consent ended or the last e-mail was sent.',
    'communicationConsents.list.proofKept.period.many':
      'It is kept for {count} years, counted from the end of the year in which the consent ended or the last e-mail was sent.',
    'communicationConsents.list.proofKept.period.other':
      'It is kept for {count} years, counted from the end of the year in which the consent ended or the last e-mail was sent.',
    'communicationConsents.list.proofKept.access': 'Only authorised staff can see it, and no e-mail is sent from it.',
  },
  'pl-PL': {
    'communicationConsents.privacyPolicy': 'Polityka prywatności (otwiera się w nowej karcie)',
    'communicationConsents.withdraw.title': 'Wycofanie zgody',
    'communicationConsents.withdraw.heading': 'Nie chcesz już tych e-maili?',
    'communicationConsents.withdraw.body':
      'Wycofaj zgodę, a przestaniemy wysyłać Ci wiadomości takie jak ta, z której pochodzi ten link. Nic się nie zmieni, dopóki nie naciśniesz przycisku.',
    'communicationConsents.withdraw.submit': 'Wycofaj zgodę',
    'communicationConsents.withdraw.pending': 'Wycofywanie…',
    'communicationConsents.withdraw.doneHeading': 'Zgoda została wycofana',
    'communicationConsents.withdraw.doneBody': 'Nie będziemy już wysyłać Ci tych wiadomości.',
    'communicationConsents.withdraw.unavailable': 'Nie udało się teraz wycofać zgody. Nic się nie zmieniło — spróbuj ponownie.',
    'communicationConsents.withdraw.expiredHeading': 'Otwórz link jeszcze raz',
    'communicationConsents.withdraw.expiredBody':
      'Naciśnięcie przycisku nie wycofało zgody, bo ta strona była otwarta zbyt długo albo przeglądarka blokuje pliki cookie. Otwórz link z e-maila jeszcze raz i naciśnij przycisk. Jeśli znów zobaczysz ten komunikat, najpierw zezwól na pliki cookie tego sklepu.',
    'communicationConsents.withdrawInvalid.title': 'Ten link już nie działa',
    'communicationConsents.withdrawInvalid.heading': 'Ten link już nie działa',
    'communicationConsents.withdrawInvalid.body':
      'Link, który miał wyłączyć te wiadomości, już nie działa. Nadal możesz wybrać, jakie e-maile otrzymujesz: zaloguj się, a od razu otworzą się Twoje zgody na e-maile.',
    'communicationConsents.withdrawInvalid.bodySignedIn':
      'Link, który miał wyłączyć te wiadomości, już nie działa. Nadal możesz wybrać, jakie e-maile otrzymujesz, w swoich zgodach na e-maile.',
    'communicationConsents.withdrawInvalid.bodyNoAccess':
      'Link, który miał wyłączyć te wiadomości, już nie działa. Twoje konto nie ma dostępu do tego sklepu, dlatego skontaktuj się ze sklepem, aby wycofać zgodę.',
    'communicationConsents.withdrawInvalid.signIn': 'Zaloguj się, aby zarządzać zgodami na e-maile',
    'communicationConsents.withdrawInvalid.manage': 'Zarządzaj zgodami na e-maile',
    'communicationConsents.withdrawInvalid.forgotPassword': 'Nie pamiętasz hasła?',
    'communicationConsents.list.heading': 'Zgody na e-maile',
    'communicationConsents.list.intro': 'Poniżej są Twoje aktywne zgody. Każdą możesz wycofać w dowolnej chwili.',
    'communicationConsents.list.empty': 'Nie masz aktywnych zgód na e-maile.',
    'communicationConsents.list.grantedCheckout': 'Zgoda z {date}, przy składaniu zamówienia',
    'communicationConsents.list.grantedAccount': 'Zgoda z {date}, na koncie',
    'communicationConsents.list.granted': 'Zgoda z {date}',
    'communicationConsents.list.shop': 'Sklep: {shop}',
    'communicationConsents.list.withdraw': 'Wycofaj',
    'communicationConsents.list.withdrawNamed': 'Wycofaj: {label}',
    'communicationConsents.list.withdrawNamedShop': 'Wycofaj: {label}, {shop}',
    'communicationConsents.list.withdrawn': 'Zgoda została wycofana.',
    'communicationConsents.list.loadError': 'Nie udało się wczytać Twoich zgód.',
    'communicationConsents.list.retry': 'Spróbuj ponownie',
    'communicationConsents.list.proofKept.address':
      'Jeśli Twoje konto zostanie usunięte, sklep zachowa zapis tych zgód: ich treść, daty i Twój adres e-mail w postaci zaszyfrowanej.',
    'communicationConsents.list.proofKept.noAddress':
      'Jeśli Twoje konto zostanie usunięte, sklep zachowa zapis tych zgód: ich treść i daty.',
    'communicationConsents.list.proofKept.period.one':
      'Zapis jest przechowywany przez {count} rok od końca roku, w którym zgoda wygasła lub wysłano ostatnią wiadomość.',
    'communicationConsents.list.proofKept.period.few':
      'Zapis jest przechowywany przez {count} lata od końca roku, w którym zgoda wygasła lub wysłano ostatnią wiadomość.',
    'communicationConsents.list.proofKept.period.many':
      'Zapis jest przechowywany przez {count} lat od końca roku, w którym zgoda wygasła lub wysłano ostatnią wiadomość.',
    'communicationConsents.list.proofKept.period.other':
      'Zapis jest przechowywany przez {count} roku od końca roku, w którym zgoda wygasła lub wysłano ostatnią wiadomość.',
    'communicationConsents.list.proofKept.access':
      'Widzą go tylko upoważnieni pracownicy i nie są z niego wysyłane żadne wiadomości.',
  },
});
