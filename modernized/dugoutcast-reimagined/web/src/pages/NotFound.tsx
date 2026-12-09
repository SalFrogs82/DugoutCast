import { Link } from "react-router";

/** Also shown for a game that is not the caller's: the server answers 404 for both (RB-064). */
export function NotFoundPage() {
  return (
    <section className="flex flex-col gap-3 py-10">
      <h1 className="text-2xl font-bold">We couldn't find that</h1>
      <p>It may have been deleted, or the link is wrong.</p>
      <Link to="/games" className="underline">
        Back to my games
      </Link>
    </section>
  );
}
