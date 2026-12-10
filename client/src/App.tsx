import "./App.css";
import { useEffect, useState } from "react";
import Whiteboard from "./Whiteboard";
import Account from "./Account";

function getRoomFromURL(): string | null {
  const room = new URLSearchParams(window.location.search).get("room");

  return room && /^[a-zA-Z0-9_-]{1,64}$/.test(room)
    ? room
    : null;
}

function App() {
  const [roomId, setRoomId] = useState<string | null>(
    getRoomFromURL
  );

  useEffect(() => {
    function handlePopState() {
      setRoomId(getRoomFromURL());
    }

    window.addEventListener("popstate", handlePopState);

    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, []);

  function openBoard(id: string = crypto.randomUUID()) {
    const url = new URL(window.location.href);

    url.searchParams.set("room", id);
    url.hash = "";

    window.history.pushState({}, "", url);
    setRoomId(id);
  }

  function closeBoard() {
    const url = new URL(window.location.href);

    url.searchParams.delete("room");
    url.hash = "";

    window.history.pushState({}, "", url);
    setRoomId(null);
  }

  function joinBoard() {
    const input = window.prompt(
      "Enter your CollabBoard invitation link or room ID"
    );

    if (!input?.trim()) return;

    try {
      const value = input.trim();

      const room = /^[a-zA-Z0-9_-]{1,64}$/.test(value)
        ? value
        : new URL(value).searchParams.get("room");

      if (!room || !/^[a-zA-Z0-9_-]{1,64}$/.test(room)) {
        throw new Error("Invalid room");
      }

      openBoard(room);
    } catch {
      window.alert(
        "Please enter a valid CollabBoard invitation link or room ID."
      );
    }
  }

  if (roomId) {
    return (
      <Whiteboard
        key={roomId}
        boardId={roomId}
        onBack={closeBoard}
      />
    );
  }

  return (
    <main
      className="landing"
      onClick={(event) => {
        if (!(event.target instanceof Element)) return;

        const link = event.target.closest(
          'a[href="#workspace"]'
        );

        if (link) {
          event.preventDefault();
          openBoard();
        }
      }}
    >
      <nav className="nav">
        <a className="logo" href="#">
          CollabBoard
        </a>

        <ul>
          <li>
            <a href="#features">Features</a>
          </li>

          <li>
            <a href="#workspace">Workspace</a>
          </li>

          <li>
            <a href="#collaboration">Collaboration</a>
          </li>

          <li>
            <a href="#start">Get started</a>
          </li>
        </ul>

        <div className="nav-right">
          <Account openBoard={openBoard} />
          <a className="btn" href="#workspace">
            Open workspace
          </a>
        </div>
      </nav>

      <div className="shell">
        <section className="hero">
          <h1 className="serif">
            Your space for ideas, sketches, and big plans
          </h1>

          <a className="btn light" href="#workspace">
            Open CollabBoard
          </a>

          <div className="app" id="workspace">
            <aside className="sidebar">
              <div className="dots">
                <i />
                <i />
                <i />
              </div>

              <p
                className="sidebar-action"
                role="button"
                tabIndex={0}
                style={{ cursor: "pointer" }}
                onClick={() => openBoard()}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" ||
                    event.key === " "
                  ) {
                    event.preventDefault();
                    openBoard();
                  }
                }}
              >
                ＋ New board
              </p>

              <b>My Workspace</b>
              <p className="on">All Boards</p>
              <p>Recent</p>
              <p>Starred</p>

              <b>Projects</b>
              <p>Brainstorming</p>
              <p>Project Ideas</p>
            </aside>

            <div className="main">
              <div className="main-heading">
                <h3>All Boards</h3>
              </div>

              <div className="cards">
                <div className="note n1">
                  <h5>Idea Garden</h5>
                  ✦ First thoughts
                  <br />↗ New possibilities
                  <br />✎ Sketch your ideas
                </div>

                <div className="note n2">
                  <h5>Project Plan</h5>
                  Monday
                  <br />☐ Brainstorm
                  <br />Tuesday
                  <br />☐ Organize ideas
                </div>

                <div className="note n3">
                  <h5>Big Ideas</h5>
                  What if we tried something different?
                  Let's collect our thoughts and connect
                  the dots.
                </div>

                <div className="note n4">
                  <h5>Creative Corner</h5>
                  01. Sketch
                  <br />02. Connect
                  <br />03. Explore
                  <br />04. Create
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      <section className="sec" id="features">
        <h2 className="serif">
          Not just a blank canvas,
          <br />
          it's a space for <em>your ideas.</em>
        </h2>

        <div className="icons">
          <div>
            <span>✎</span>Sketch
          </div>

          <div>
            <span>▱</span>Shapes
          </div>

          <div>
            <span>✦</span>Brainstorm
          </div>

          <div>
            <span>↗</span>Connect ideas
          </div>

          <div>
            <span>◎</span>Collaborate
          </div>
        </div>
      </section>

      <section className="panel blue" id="collaboration">
        <div className="win">
          <div className="w w1">
            <div className="dots">
              <i />
              <i />
              <i />
            </div>

            <div className="in">
              <div className="chk">
                <i />Start with an idea
              </div>

              <div className="chk">
                <i />Add a sketch
              </div>

              <div className="chk">
                <i />Make a connection
              </div>
            </div>
          </div>

          <div className="w w2">
            <div className="dots">
              <i />
              <i />
              <i />
            </div>

            <div className="in cream">
              <h3 className="panel-note-title">
                The idea board
              </h3>

              <div className="chk">
                <i />Collect your thoughts
              </div>

              <div className="chk">
                <i />Explore new directions
              </div>

              <div className="chk">
                <i />Bring the plan together
              </div>
            </div>
          </div>
        </div>

        <div>
          <div className="eyebrow">CREATE</div>

          <h2 className="serif">
            From first thought
            <br />
            to shared vision
          </h2>

          <p>
            Give your ideas a place to grow. Sketch
            concepts, organize thoughts, and build a
            clearer picture of what you want to create.
          </p>

          <div className="mini">
            <div>✎ Freeform sketching</div>
            <div>▱ Shapes and notes</div>
            <div>✦ Visual brainstorming</div>
            <div>☁ Share ideas</div>
          </div>
        </div>
      </section>

      <section className="panel green">
        <div>
          <div className="eyebrow">IMAGINE</div>

          <h2 className="serif">
            Imagine what happens when your ideas come
            together
          </h2>

          <p>
            Turn a scattered collection of thoughts into
            a visual space where new connections can
            happen.
          </p>
        </div>

        <div>
          <div className="two">
            <div className="box">
              <h4>✦ Your creative toolkit</h4>

              <div className="apps">
                <i className="app-icon peach" />
                <i className="app-icon dark" />
                <i className="app-icon teal" />
                <i className="app-icon white" />
                <i className="app-icon lilac" />
                <i className="app-icon blue-icon" />
                <i className="app-icon pink" />
                <i className="app-icon black" />
              </div>
            </div>

            <div className="box">
              <h4>▦ Build your board</h4>

              <div className="apps">
                <i className="app-icon pink" />
                <i className="app-icon peach" />
                <i className="app-icon lilac" />
                <i className="app-icon dark" />
                <i className="app-icon white" />
                <i className="app-icon teal" />
                <i className="app-icon blue-icon" />
                <i className="app-icon black" />
              </div>
            </div>
          </div>

          <div className="box">
            <h4>✎ What will you create?</h4>

            <div className="build">
              <span>Idea Map</span>
              <span>Project Plan</span>
              <span>Brainstorm</span>
              <span>Creative Board</span>
            </div>
          </div>

          <div className="box community">
            <h4>👥 Better ideas, together</h4>

            <div className="community-copy">
              <b>One shared space</b>
            </div>
          </div>
        </div>
      </section>

      <section className="sec" id="start">
        <h2 className="serif">
          Your ideas, your space
        </h2>

        <div className="price">
          <div className="pc">
            <h4>Create</h4>

            <b>New board</b>

            <p>
              Create a new canvas for sketches, diagrams,
              notes and collaborative ideas.
            </p>

            <a className="btn" href="#workspace">
              Create board
            </a>
          </div>

          <div className="pc pro">
            <h4>Collaborate</h4>

            <b>Join board</b>

            <p>
              Join an existing shared board using an
              invitation link and collaborate in real time.
            </p>

            <a
              className="btn"
              href="#start"
              onClick={(event) => {
                event.preventDefault();
                joinBoard();
              }}
            >
              Join board
            </a>
          </div>
        </div>
      </section>

      <section className="cta">
        <h2 className="serif">
          Let's make something great
        </h2>

        <p>
          Your next idea needs a little space to grow.
        </p>

        <a className="btn" href="#start">
          Enter CollabBoard
        </a>
      </section>

      <footer>
        <div>
          <b>CollabBoard</b>
          <a href="#features">Features</a>
          <a href="#workspace">Workspace</a>
        </div>

        <div>
          <b>Explore</b>
          <a href="#collaboration">How it works</a>
          <a href="#start">Get started</a>
        </div>

        <div>
          <b>Project</b>
          <a href="#features">Our vision</a>
          <a href="#workspace">Board preview</a>
        </div>
      </footer>
    </main>
  );
}

export default App;