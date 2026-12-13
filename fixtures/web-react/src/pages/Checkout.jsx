// Known violation: the visible text is not linked to the inputs (label).
export default function Checkout() {
  return (
    <>
      <h1>Checkout</h1>
      <form className="address-form">
        <span>Full name</span> <input name="fullName" />
        <span>Email</span> <input name="email" type="email" />
        <button type="submit">Place order</button>
      </form>
    </>
  );
}
