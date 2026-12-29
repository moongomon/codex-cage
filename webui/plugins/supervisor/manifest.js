export const manifest={id:'cage.supervisor',scope:'account',version:'1.0.0',apiVersion:1,
  schemaVersion:1,settingsVersion:1,permissions:['turn.metadata','turn.text','history.review','jobs.run','turn.continue'],
  contributes:{views:[],commands:[{name:'supervise'}]}};
export const defaultLimit=5;
export const validLimit=value=>value===null||Number.isSafeInteger(value)&&value>=1;
export const historyWindow=20;
export function validBudget(b){
  return b&&validLimit(b.minutes)&&(b.minutes===null||b.minutes<=10080)&&validLimit(b.tokens)&&
    validLimit(b.repeats)&&(b.repeats===null||b.repeats<=historyWindow);
}
