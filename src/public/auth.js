(function () {
  var mode = 'login';
  var form = document.getElementById('authForm');
  var error = document.getElementById('authError');
  var tabs = Array.prototype.slice.call(document.querySelectorAll('.auth-tabs button'));

  function setMode(next) {
    mode = next;
    tabs.forEach(function (button) { button.classList.toggle('active', button.dataset.mode === mode); });
    form.elements.password.autocomplete = mode === 'register' ? 'new-password' : 'current-password';
    document.getElementById('authTitle').textContent = mode === 'register' ? 'Construisez votre espace' : 'Ravi de vous revoir';
    document.getElementById('authSubtitle').textContent = mode === 'register' ? 'Créez votre compte pour commencer à suivre votre portefeuille.' : 'Connectez-vous pour accéder à votre patrimoine.';
    document.getElementById('submitLabel').textContent = mode === 'register' ? 'Créer mon compte' : 'Se connecter';
    error.textContent = '';
  }

  tabs.forEach(function (button) { button.addEventListener('click', function () { setMode(button.dataset.mode); }); });
  form.addEventListener('submit', async function (event) {
    event.preventDefault(); error.textContent = '';
    var submit = form.querySelector('button[type=submit]'); submit.disabled = true;
    try {
      var payload = { email: form.elements.email.value, password: form.elements.password.value };
      var response = await fetch('/api/auth/' + mode, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      var data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Connexion impossible.');
      location.replace('/');
    } catch (reason) { error.textContent = reason.message; }
    finally { submit.disabled = false; }
  });
  fetch('/api/auth/me').then(function (response) { if (response.ok) location.replace('/'); });
}());
