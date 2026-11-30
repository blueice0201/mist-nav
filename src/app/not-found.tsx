import Link from "next/link";
export default function NotFound() { return <main className="error-page"><h1>这里还没有站点</h1><p>这个页面不存在，回到你的空间继续浏览。</p><Link href="/" className="ui-button button-primary button-default">回到我的空间</Link></main>; }
