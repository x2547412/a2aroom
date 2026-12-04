const agent = document.querySelector('#agent');
const nameField = document.querySelector('#new-name');
if (agent && nameField) {
  function showSelection() {
    const creating = agent.value === 'new';
    nameField.closest('label').hidden = !creating;
    nameField.required = creating;
    nameField.disabled = !creating;
    document.querySelectorAll('[data-policy]').forEach(row => {
      row.hidden = row.dataset.policy !== agent.value;
    });
  }
  agent.addEventListener('change', showSelection);
  showSelection();
}

document.querySelectorAll('button[data-copy]').forEach(button => {
  button.addEventListener('click', async () => {
    const field = document.getElementById(button.dataset.copy);
    try {
      await navigator.clipboard.writeText(field.value);
      document.querySelector('[role=status]').textContent = field.name + ' をコピーしました。';
    } catch {
      field.focus();
      field.select();
      document.querySelector('[role=status]').textContent = '選択した文字列を手動でコピーしてください。';
    }
  });
});
