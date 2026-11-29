/** A round photo, or the initials of the name (or of the e-mail) when there is none. */
export function Avatar({ photo, name, email, size = 40 }) {
  const label = (name || email || '?').trim();
  const initials = (name ? name.split(/\s+/).map((w) => w[0]).join('') : label[0] || '?').slice(0, 2).toUpperCase();
  const style = { width: size, height: size, fontSize: Math.round(size * 0.4) };
  return photo
    ? <img className="avatar" src={photo} alt="" width={size} height={size} style={style} />
    : <span className="avatar initials" aria-hidden="true" style={style}>{initials}</span>;
}
