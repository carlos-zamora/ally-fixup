// Known violation: icon-only button without an accessible name (button-name).
// The `label` prop exists but is not used.
export default function IconButton({ icon, label, onClick }) {
  return (
    <button type="button" className="icon-button" onClick={onClick}>
      {icon}
    </button>
  );
}
