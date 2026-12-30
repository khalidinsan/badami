import { describe, expect, it } from "vitest";
import { find, showsRefusal } from "./fields";

/** Which field got which role. Ids stand for what a person would say the field is. */
function roles(html: string, focus?: string, hidden: string[] = []) {
  document.body.innerHTML = html;
  const found = find(document, (input) => !hidden.includes(input.id), focus ? document.getElementById(focus) : null);
  const ids = (list: HTMLInputElement[]) => list.map((input) => input.id).join(" ");
  return { kind: found.kind, username: found.username?.id, current: found.current?.id, fresh: ids(found.fresh), code: ids(found.code) };
}
const none = { username: undefined, current: undefined, fresh: "", code: "" };

describe("find", () => {
  it("prefers what the page declares over what it is called", () => {
    expect(roles(`<form><input id="mail" name="email"><input id="u" name="field7" autocomplete="username"><input id="p" type="password"></form>`)).toEqual({
      ...none, kind: "login", username: "u", current: "p",
    });
  });

  it("does not take a name for the username", () => {
    const { username, fresh } = roles(
      `<form><input id="mail" name="email"><input id="last" name="last_name"><input id="a" type="password" name="new_password"><input id="b" type="password" name="repeat_password"></form>`,
    );
    expect(username).toBe("mail");
    expect(fresh).toBe("a b");
  });

  it("tells old, new, and repeated password apart, in any order", () => {
    expect(roles(`<form><input id="n" type="password" name="newPassword"><input id="r" type="password" name="confirmPassword"><input id="o" type="password" name="oldPassword"></form>`)).toEqual({
      ...none, kind: "change", current: "o", fresh: "n r",
    });
    expect(roles(`<form><label for="o">Kata sandi lama</label><input id="o" type="password"><label for="n">Kata sandi baru</label><input id="n" type="password"></form>`)).toEqual({
      ...none, kind: "change", current: "o", fresh: "n",
    });
  });

  it("never gives a current password to a sign up form, unless the user is in that field", () => {
    const html = `<form><h1>Create account</h1><input id="u" name="email"><input id="p" type="password" autocomplete="new-password"><button>Sign up</button></form>`;
    expect(roles(html).kind).toBe("signup");
    expect(roles(html, "p").kind).toBe("login");
  });

  it("takes the form that the user is in", () => {
    const html = `<form><input id="u1" name="user"><input id="p1" type="password"></form><form><input id="u2" name="user"><input id="p2" type="password"></form>`;
    expect(roles(html).current).toBe("p1");
    expect(roles(html, "u2").current).toBe("p2");
  });

  it("ignores what a person can't see", () => {
    expect(roles(`<form><input id="trap" name="username"><input id="u" name="login"><input id="p0" type="password"><input id="p" type="password"></form>`, undefined, ["trap", "p0"])).toEqual({
      ...none, kind: "login", username: "u", current: "p",
    });
  });

  it.each([
    [`<input id="x" type="password" name="cvv">`],
    [`<input id="x" type="password" autocomplete="cc-csc">`],
    [`<label>Card number <input id="x"></label>`],
    [`<form role="search"><input id="x" name="username"></form>`],
    [`<form><h1>Log in</h1><input id="x" name="search_user"></form>`],
    [`<form><input id="x" name="voucher_code" maxlength="6"></form>`],
    [`<form><input id="x" name="postal-code" maxlength="5" inputmode="numeric"></form>`],
    [`<form><h2>Subscribe to our newsletter</h2><input id="x" type="email"><button>Continue</button></form>`],
    [`<form><h2>Contact</h2><input id="x" type="email"><button>Send</button></form>`],
  ])("leaves alone: %s", (html) => {
    expect(roles(html)).toEqual({ ...none, kind: "none" });
  });

  it("finds one-time codes, whole and split", () => {
    expect(roles(`<input id="c" autocomplete="one-time-code">`).code).toBe("c");
    expect(roles(`<input id="c" name="otpCode" type="password">`)).toEqual({ ...none, kind: "code", code: "c" });
    const boxes = (n: number) => Array.from({ length: n }, (_, i) => `<input id="b${i}" maxlength="1">`).join("");
    expect(roles(boxes(6)).code).toBe("b0 b1 b2 b3 b4 b5");
    expect(roles(boxes(3)).code).toBe("");
  });

  it("works without a form", () => {
    expect(roles(`<div><div><input id="q" name="topic"></div><section><div><input id="u" type="email"></div><div><input id="p" type="password"></div></section></div>`)).toEqual({
      ...none, kind: "login", username: "u", current: "p",
    });
  });
});

describe("showsRefusal", () => {
  it("reads an error only near the form and only about the login", () => {
    // jsdom has no layout
    Element.prototype.checkVisibility = () => true;
    const refused = (extra: string) => {
      document.body.innerHTML = `<div><form><input name="user"><input type="password"></form>${extra}</div>`;
      return showsRefusal(find(document, () => true));
    };
    expect(refused(`<p role="alert">Wrong password</p>`)).toBe(true);
    expect(refused(`<p class="form-error">Kata sandi salah</p>`)).toBe(true);
    expect(refused(`<p role="alert">We use cookies</p>`)).toBe(false);
    expect(refused("")).toBe(false);
  });
});
