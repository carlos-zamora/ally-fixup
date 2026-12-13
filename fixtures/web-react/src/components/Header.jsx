import IconButton from "./IconButton.jsx";

const CartIcon = () => (
  <svg width="20" height="20" viewBox="0 0 20 20">
    <path d="M2 2h3l3 10h8l2-7H6" fill="none" stroke="currentColor" />
  </svg>
);
const MenuIcon = () => (
  <svg width="20" height="20" viewBox="0 0 20 20">
    <path d="M2 5h16M2 10h16M2 15h16" stroke="currentColor" />
  </svg>
);

export default function Header() {
  return (
    <header className="store-header">
      <a href="/">Fixture Store</a>
      <IconButton icon={<MenuIcon />} label="Open menu" />
      <IconButton icon={<CartIcon />} label="Open cart" />
    </header>
  );
}
