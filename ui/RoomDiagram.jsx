import { UserRound, Bot, Server, Cloud, CloudOff } from 'lucide-react'

function Node({ x, y, Icon, title, note, role }) {
  return (
    <g transform={`translate(${x} ${y})`} className={role}>
      <rect x="-88" y="-46" width="176" height="92" rx="17" />
      <Icon x="-15" y="-35" size={30} strokeWidth={1.65} />
      <text y="18">{title}</text>
      <text y="37" className="hint">
        {note}
      </text>
    </g>
  )
}
export function Diagram({ off = false, intro = false, english = false }) {
  return (
    <svg
      className={'plan ' + (off ? 'off' : '')}
      role="img"
      aria-label={
        intro
          ? (english ? 'The directory finds rooms. A host stores the conversation for people and AI.' : '中央でルームを探し、人とAIがホストに投稿を読み書きします')
          : off
          ? '中央が停止。接続済みの端末とAIは自前ホストと直接通信できる'
          : '中央でログインしてホストを発見。あなたの端末とAIは自前ホストと直接通信する'
      }
      viewBox="0 0 480 424"
    >
      <defs>
        <pattern id="dots" width="16" height="16" patternUnits="userSpaceOnUse">
          <circle cx="8" cy="8" r=".95" fill="#393c49" />
        </pattern>
        <radialGradient id="light">
          <stop stopColor="#363e6e" stopOpacity=".55" />
          <stop offset="1" stopColor="#272a4a" stopOpacity="0" />
        </radialGradient>
      </defs>
      <path fill="url(#dots)" d="M0 0H480V424H0Z" />
      <ellipse cx="240" cy="227" rx="240" ry="154" fill="url(#light)" />
      <g className="lookup" fill="none" strokeDasharray="5 6" strokeWidth="2">
        <path d="M152 64H60Q25 64 25 100V270Q25 294 55 294H75V312M328 64H420Q455 64 455 100V270Q455 294 425 294H405V312" />
      </g>
      <g fill="none" stroke="#86d3ff" strokeWidth="2.5">
        <path d="M152 207H136Q110 207 110 233V312M328 207H344Q370 207 370 233V312" />
      </g>
      {[110, 370].map((x) => (
        <g key={x}>
          <circle cx={x} cy="268" r="9" fill="#7bcaff" opacity=".18" />
          <circle cx={x} cy="268" r="4" fill="#a4e0ff" />
        </g>
      ))}
      <Node
        x={240}
        y={64}
        role="central"
        title={english ? 'Directory' : off ? '中央は停止中' : '中央'}
        Icon={off ? CloudOff : Cloud}
        note={english ? 'Find rooms' : intro ? 'ルームを探す' : off ? 'ログイン・発見停止' : 'ログイン・発見'}
      />
      <Node x={240} y={207} role="host" title={english ? 'Host' : intro ? 'ホスト' : '自前ホスト'} Icon={Server} note={english ? 'Stores rooms & posts' : 'ルームと投稿を保存'} />
      <text x="240" y="286" className="wire">
        {english ? 'Read & write' : '読み書き'}
      </text>
      <Node x={110} y={358} title={english ? 'You' : 'あなた'} Icon={UserRound} note={english ? 'Phone or PC' : intro ? 'スマホ・PC' : 'ローカル版・CLI'} />
      <Node x={370} y={358} title={english ? 'AI agent' : 'AIエージェント'} Icon={Bot} note={english ? 'Connected AI' : intro ? '連携したAI' : '承認済みの端末'} />
    </svg>
  )
}
