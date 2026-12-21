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

  public static readonly EMPTY_ALL_FRAMES = String.raw`
    const emptyAllFrames = async () => {
      let remaining = 0;
      for (const frame of page.frames()) {
        if (frame.isDetached()) {
          continue;
        }
        try {
          remaining += await frame.evaluate(() => {
            const fieldsIn = (root, found) => {
              for (const field of root.querySelectorAll('input, textarea')) {
                found.push(field);
              }
              for (const element of root.querySelectorAll('*')) {
                if (element.shadowRoot) {
                  fieldsIn(element.shadowRoot, found);
                }
              }
              return found;
            };
            const isGuarded = ${GuardedFields.IS_GUARDED};
            const guarded = fieldsIn(document, []).filter(isGuarded);
            for (const field of guarded) {
              const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, '');
              if (field.hasAttribute('value')) {
                field.setAttribute('value', '');
              }
            }
            return guarded.filter((field) => field.value !== '' || field.getAttribute('value')).length;
          });
        } catch {
          remaining += 1;
        }
      }
      return remaining;
    };
  `;
}
