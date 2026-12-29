// Other flows start with a saved introduction preference. intro-test covers fresh visits.
export async function returningVisitor(page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('a2aroom.intro.hiddenUntil')) {
      localStorage.setItem('a2aroom.intro.hiddenUntil', String(Date.now() + 30 * 86400000))
    }
  })
}
