// ghr has one account and no username. Password managers file a login under a
// username, so each password form carries this fixed one ahead of its password
// fields. It is a text input kept off screen: some managers skip an input of
// type hidden or one that is not displayed. The form must be positioned, or
// the off-screen box can widen the page.
export function UsernameField() {
  return <input type="text" name="username" autoComplete="username" value="ghr" readOnly tabIndex={-1} aria-hidden="true" className="sr-only" />
}
