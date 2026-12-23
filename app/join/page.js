import Login from '../login';

// where invitation and reset links lead, signed in or not; the token stays in the address's fragment
export default function Join() {
  return <Login join />;
}
