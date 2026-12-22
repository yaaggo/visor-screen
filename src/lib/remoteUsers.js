// Quem pode usar o controle remoto (por enquanto so o yago). Separado de lib/remote/ para o Shell
// nao carregar o controle remoto inteiro so para saber se mostra o botao.
export const REMOTE_USERS = ['yago']
export const remoteAllowed = (profile) => !!profile && REMOTE_USERS.includes(String(profile.username).toLowerCase())
