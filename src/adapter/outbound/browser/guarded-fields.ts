export class GuardedFields {
  public static readonly IS_GUARDED = String.raw`(field) => {
    const tag = field.tagName.toLowerCase();
    if (tag !== 'input' && tag !== 'textarea') {
      return false;
    }
    const secretWord = /passw|pwd|^pw$/i;
    const text = (node) => (node ? node.textContent || '' : '');
    const labelledBy = String(field.getAttribute('aria-labelledby') || '')
      .split(/\s+/)
      .map((id) => text(document.getElementById(id)))
      .join(' ');
    const names = [
      Array.from(field.labels || []).map(text).join(' '),
      field.getAttribute('aria-label'),
      labelledBy,
      field.getAttribute('placeholder'),
      field.getAttribute('title'),
    ].join(' ');
    return (
      field.type === 'password' ||
      field.hasAttribute('data-agent-secret') ||
      String(field.getAttribute('autocomplete') || '').split(/\s+/).some((token) => token === 'current-password' || token === 'new-password') ||
      secretWord.test(String(field.getAttribute('name') || '')) ||
      secretWord.test(String(field.id || '')) ||
      /passw|비밀번호/i.test(names)
    );
  }`;
}
