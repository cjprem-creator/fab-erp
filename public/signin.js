(function (root) {
  const NETWORK_MESSAGE = "Can't reach Faber-X. Check your connection and try again.";
  const BAD_LOGIN_MESSAGE = 'Incorrect username or password';

  function signInErrorText(status, serverMessage, network) {
    if (network) return NETWORK_MESSAGE;
    const message = String(serverMessage || '').trim();
    if (status === 401 && (!message || message === 'Invalid credentials')) return BAD_LOGIN_MESSAGE;
    return message || BAD_LOGIN_MESSAGE;
  }

  function isNetworkError(err) {
    if (!err) return true;
    if (err.network) return true;
    const name = String(err.name || '');
    const message = String(err.message || '');
    return name === 'TypeError' || /failed to fetch|networkerror|load failed|network request failed/i.test(message);
  }

  function bindPasswordToggle(input, button) {
    if (!input || !button) return;
    const sync = () => {
      const shown = input.type === 'text';
      button.setAttribute('aria-label', shown ? 'Hide password' : 'Show password');
      button.setAttribute('aria-pressed', shown ? 'true' : 'false');
      button.classList.toggle('is-shown', shown);
    };
    button.addEventListener('click', () => {
      input.type = input.type === 'password' ? 'text' : 'password';
      sync();
      input.focus();
    });
    sync();
  }

  function bindClearOnType(fields, clear) {
    (fields || []).forEach(field => {
      if (!field) return;
      field.addEventListener('input', clear);
    });
  }

  const api = {
    NETWORK_MESSAGE,
    BAD_LOGIN_MESSAGE,
    signInErrorText,
    isNetworkError,
    bindPasswordToggle,
    bindClearOnType,
  };
  root.SignIn = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
