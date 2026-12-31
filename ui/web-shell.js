// Module scope is immutable for the lifetime of this page. Validate this
// snapshot in web-entry before loading either service or any browser state.
export const mode = document.body.getAttribute('data-app')
