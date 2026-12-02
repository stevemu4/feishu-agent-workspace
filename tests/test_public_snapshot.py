import importlib.util,json,pathlib,unittest
spec=importlib.util.spec_from_file_location('exporter',pathlib.Path(__file__).resolve().parents[1]/'server/public-readonly/export_snapshot.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class SnapshotTests(unittest.TestCase):
 def test_logs_exclude_content(self):
  raw=json.dumps({'timestamp':'2026-11-17T10:00:00Z','level':'error','event':'connection_closed','message':'private text','token':'secret','email':'person@example.com'})+'\npassword=secret\n'+json.dumps({'event':'private text','message':'secret'})
  result=m.safe_log(raw);self.assertIn('connection_closed',result)
  for s in ['secret','person@example','private text']:self.assertNotIn(s,result)
 def test_task_metadata_only(self):
  r=m.project('/agents/contract/admin/runs',{'items':[{'id':'j1','title':'Private client contract','state':'ok','result':'private content','args':{'token':'secret'},'createdAt':'now'}]})
  self.assertEqual(r['items'][0]['title'],'合同审阅任务');self.assertNotIn('private',json.dumps(r).lower());self.assertNotIn('args',r['items'][0])
 def test_unredacted_logs_refused(self):
  with self.assertRaises(ValueError):m.project('/agents/project/logs?level=all',{'text':'private'})
 def test_unknown_route_refused(self):
  with self.assertRaises(ValueError):m.project('/agents/project/admin/config',{})
if __name__=='__main__':unittest.main()
